#!/usr/bin/env bash
set -e
export NODE_OPTIONS="${NODE_OPTIONS:---dns-result-order=ipv4first}"

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$DIR/frontend/dist/frontend/browser"
DEPLOY_DIR="$DIR/dist_frontend/vercel-deploy"

echo "📦 Сборка фронтенда..."
cd "$DIR/frontend"
npm run build

echo "📦 Подготовка файлов для Vercel..."
rm -rf "$DEPLOY_DIR"
mkdir -p "$DEPLOY_DIR"
cp -r "$DIST_DIR"/* "$DEPLOY_DIR"/

# Привязываем к официальному проекту recro-player
mkdir -p "$DEPLOY_DIR/.vercel"
cat << 'EOF' > "$DEPLOY_DIR/.vercel/project.json"
{
  "projectId": "prj_C6l6dXOeMIfDCk8TWxFhyrqTN8Zr",
  "orgId": "team_SHpRT2P2J98eHqq9rpLLzAW6",
  "projectName": "recro-player"
}
EOF

cat << 'EOF' > "$DEPLOY_DIR/vercel.json"
{
  "version": 2,
  "cleanUrls": false,
  "rewrites": [
    {
      "source": "/api/:match*",
      "destination": "https://api.recro.site/api/:match*"
    },
    {
      "source": "/cache/:match*",
      "destination": "https://api.recro.site/cache/:match*"
    },
    {
      "source": "/recro.apk",
      "destination": "/recro.apk"
    },
    {
      "source": "/recro.ipa",
      "destination": "/recro.ipa"
    },
    {
      "source": "/recro.AppImage",
      "destination": "/recro.AppImage"
    },
    {
      "source": "/recro.deb",
      "destination": "/recro.deb"
    },
    {
      "source": "/recro.rpm",
      "destination": "/recro.rpm"
    },
    {
      "source": "/install.sh",
      "destination": "/install.sh"
    },
    {
      "source": "/((?!api/|cache/|.*\\.(?:js|mjs|css|map|png|jpg|jpeg|webp|gif|svg|ico|woff|woff2|ttf|json|webmanifest|plist|apk|ipa|AppImage|deb|rpm|sh|txt|xml)$).*)",
      "destination": "/index.html"
    }
  ],
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        {
          "key": "Cross-Origin-Opener-Policy",
          "value": "same-origin-allow-popups"
        },
        {
          "key": "Strict-Transport-Security",
          "value": "max-age=31536000; includeSubDomains"
        },
        {
          "key": "X-Content-Type-Options",
          "value": "nosniff"
        },
        {
          "key": "X-Frame-Options",
          "value": "DENY"
        },
        {
          "key": "Referrer-Policy",
          "value": "strict-origin-when-cross-origin"
        },
        {
          "key": "Permissions-Policy",
          "value": "camera=(), microphone=(), geolocation=()"
        },
        {
          "key": "Content-Security-Policy",
          "value": "default-src 'self'; script-src 'self' 'unsafe-inline' blob: https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: data: https:; connect-src 'self' https: wss:; frame-src https://accounts.google.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests"
        }
      ]
    },
    {
      "source": "/(.*-(?:[A-Z0-9]{8})\\.(?:js|css))",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "public, max-age=31536000, immutable"
        }
      ]
    },
    {
      "source": "/(.*\\.(?:woff2|svg|png|jpg|jpeg|webp))",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "public, max-age=604800"
        }
      ]
    },
    {
      "source": "/",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "no-cache, no-store, must-revalidate"
        }
      ]
    },
    {
      "source": "/index.html",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "no-cache, no-store, must-revalidate"
        }
      ]
    },
    {
      "source": "/sw.js",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "no-cache, no-store, must-revalidate"
        }
      ]
    },
    {
      "source": "/manifest.webmanifest",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "no-cache, no-store, must-revalidate"
        }
      ]
    },
    {
      "source": "/manifest.json",
      "headers": [
        {
          "key": "Cache-Control",
          "value": "no-cache, no-store, must-revalidate"
        }
      ]
    }
  ]
}
EOF

echo "🚀 Деплой на Vercel (recro-player)..."
cd "$DEPLOY_DIR"
DEPLOY_OUTPUT=$(CI=1 NO_UPDATE_NOTIFIER=1 vercel --prod --yes)
echo "$DEPLOY_OUTPUT"
DEPLOY_URL=$(echo "$DEPLOY_OUTPUT" | grep -Eo "https://[a-zA-Z0-9.-]+\.vercel\.app" | tail -n 1)

if [ -n "$DEPLOY_URL" ]; then
    echo "🔗 Назначение алиаса recro-player.vercel.app -> $DEPLOY_URL..."
    CI=1 NO_UPDATE_NOTIFIER=1 vercel alias set "$DEPLOY_URL" recro-player.vercel.app || true
fi

echo "✅ Готово! Плеер доступен: https://recro-player.vercel.app"
