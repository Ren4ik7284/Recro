#!/bin/sh
set -e

mkdir -p /app/data /var/www/recro/cache /var/www/recro/frontend

# Fast Turso Cloud Database snapshot hydration on boot
if [ -n "$TURSO_API_TOKEN" ] && [ -x /usr/local/bin/turso ]; then
    echo "[Turso] Authorizing CLI with Turso cloud..."
    /usr/local/bin/turso config set token "$TURSO_API_TOKEN" 2>/dev/null || true
    echo "[Turso] Exporting cloud snapshot to /app/data/signal.db..."
    /usr/local/bin/turso db export signal-db --output-file /app/data/signal.db --overwrite 2>/dev/null || echo "[Turso] Snapshot export skipped, syncing via Rust runtime."
fi

# Run Rust backend bound to loopback only on port 8085 (fronted by Caddy)
echo "[Entrypoint] Starting Rust backend on 127.0.0.1:8085..."
HOST=127.0.0.1 PORT=8085 /app/signal-audio-backend &
BACKEND_PID=$!

# Ensure backend started properly and didn't crash on initialization
sleep 1
if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "[Entrypoint] FATAL: Rust backend exited immediately!"
    wait "$BACKEND_PID"
    exit 1
fi
echo "[Entrypoint] Rust backend running successfully (PID $BACKEND_PID)."

# Monitor backend in background - if it crashes, terminate container so Render alerts/restarts
(
    wait "$BACKEND_PID"
    EXIT_STATUS=$?
    echo "[Entrypoint] WARNING: Rust backend exited with code $EXIT_STATUS!"
    kill -TERM 1 2>/dev/null || exit 1
) &

# Select Caddyfile: on Render/PaaS disable auto_https and bind directly to $PORT
CADDY_CONFIG="/etc/caddy/Caddyfile"
if [ -n "$RENDER" ] || [ -n "$RENDER_SERVICE_ID" ] || [ -n "$RAILWAY_ENVIRONMENT" ]; then
    LISTEN_PORT="${PORT:-10000}"
    CADDY_CONFIG="/tmp/Caddyfile.cloud"
    cat > "$CADDY_CONFIG" <<EOF
{
    auto_https off
    servers {
        protocols h1 h2
    }
}

(security_headers) {
    header -Server
    header Strict-Transport-Security "max-age=31536000; includeSubDomains"
    header X-Content-Type-Options "nosniff"
    header X-Frame-Options "DENY"
    header Referrer-Policy "strict-origin-when-cross-origin"
    header Permissions-Policy "camera=(), microphone=(), geolocation=()"
    header X-Permitted-Cross-Domain-Policies "none"
    header Cross-Origin-Opener-Policy "same-origin-allow-popups"
    header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline' blob: https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: data: https:; connect-src 'self' https: wss:; frame-src https://accounts.google.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests"
}

(cors) {
    @allowed_origin header_regexp origin Origin ^(https://(recro-player\.ru|www\.recro-player\.ru|recro-player(-[a-z0-9-]+)?\.vercel\.app|(recro|node-home)\.80\.87\.202\.157\.sslip\.io|80-87-202-157\.sslip\.io)|http://(localhost|127\.0\.0\.1)(:[0-9]+)?)$
    header @allowed_origin Access-Control-Allow-Origin "{header.Origin}"
    header @allowed_origin Access-Control-Allow-Credentials "true"
    header Vary Origin
    header Access-Control-Allow-Methods "GET, POST, OPTIONS, PUT, DELETE, PATCH, HEAD"
    header Access-Control-Allow-Headers "Authorization, Content-Type, Accept, Range, Cache-Control, X-Requested-With"
    header Access-Control-Expose-Headers "Content-Length, Accept-Ranges, Content-Range, X-Audio-Codec, X-Audio-Bitrate, X-Audio-Quality"
}

:${LISTEN_PORT} {
    handle /api/* {
        reverse_proxy 127.0.0.1:8085 {
            flush_interval -1
        }
    }

    encode zstd gzip

    handle_path /cache/* {
        root * /var/www/recro/cache
        import cors
        header X-Content-Type-Options "nosniff"
        header Content-Security-Policy "default-src 'none'; sandbox"
        header Cache-Control "public, max-age=604800, immutable"
        file_server
    }

    handle {
        root * /var/www/recro/frontend
        import security_headers
        import cors
        try_files {path} {path}/ /index.html
        @nocache path /index.html /sw.js /manifest.json /manifest.webmanifest /
        header @nocache {
            Cache-Control "no-cache, no-store, must-revalidate"
            Pragma "no-cache"
            Expires "0"
        }
        file_server {
            precompressed gzip
        }
    }
}
EOF
fi

# Run Caddy in foreground on $PORT
echo "[Entrypoint] Starting Caddy reverse proxy on port ${PORT:-10000} (config: $CADDY_CONFIG)..."
exec caddy run --config "$CADDY_CONFIG" --adapter caddyfile
