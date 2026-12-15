#!/usr/bin/env bash
set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:-frontend}"
TARGET_SERVER="$2"

REMOTE_PATH="/var/www/recro"

if [ -n "$TARGET_SERVER" ]; then
    SERVERS=("$TARGET_SERVER")
else
    # По умолчанию деплоим на основной сервер Франкфурта recro-fra
    SERVERS=("recro-fra")
    if ssh -o BatchMode=yes -o ConnectTimeout=2 monoblock "true" 2>/dev/null; then
        SERVERS+=("monoblock")
    fi
fi

echo "=================================================="
echo "🎵 Recro Deploy: Режим [${MODE}] -> Серверы [${SERVERS[*]}]"
echo "=================================================="

# 1. Сборка и деплой фронтенда
if [ "$MODE" = "frontend" ] || [ "$MODE" = "all" ]; then
    echo "📦 [1/2] Сборка фронтенда (Angular 21 + inline chunk loader)..."
    cd "$DIR/frontend"
    npm run build

    echo "📦 [2/2] Синхронизация dist_frontend и упаковка..."
    mkdir -p "$DIR/dist_frontend"
    rm -f "$DIR/dist_frontend"/main-*.js "$DIR/dist_frontend"/chunk-*.js "$DIR/dist_frontend"/styles-*.css
    cp -rf "$DIR/frontend/dist/frontend/browser/"* "$DIR/dist_frontend/"
    TAR_TMP="/tmp/recro-frontend-deploy.tar.gz"
    tar -czf "$TAR_TMP" -C "$DIR/frontend/dist/frontend/browser" .

    for SVR in "${SERVERS[@]}"; do
        echo "📤 Загрузка на сервер $SVR..."
        if scp -o ConnectTimeout=8 "$TAR_TMP" $SVR:/tmp/recro-frontend-deploy.tar.gz; then
            # Если это bebragnom89, синхронизируем Caddyfile
            if [ "$SVR" = "bebragnom89" ]; then
                scp -o ConnectTimeout=8 "$DIR/Caddyfile" $SVR:/tmp/Caddyfile 2>/dev/null || true
                ssh -o ConnectTimeout=8 $SVR "mkdir -p $REMOTE_PATH/frontend && rm -f $REMOTE_PATH/frontend/main-*.js $REMOTE_PATH/frontend/chunk-*.js $REMOTE_PATH/frontend/styles-*.css && tar -xzf /tmp/recro-frontend-deploy.tar.gz -C $REMOTE_PATH/frontend && rm -f /tmp/recro-frontend-deploy.tar.gz && mv -f /tmp/Caddyfile /etc/caddy/Caddyfile && systemctl reload caddy 2>/dev/null || systemctl restart caddy 2>/dev/null || true"
            elif [ "$SVR" = "monoblock" ]; then
                ssh -o ConnectTimeout=8 $SVR "mkdir -p $REMOTE_PATH/frontend && rm -f $REMOTE_PATH/frontend/main-*.js $REMOTE_PATH/frontend/chunk-*.js $REMOTE_PATH/frontend/styles-*.css && tar -xzf /tmp/recro-frontend-deploy.tar.gz -C $REMOTE_PATH/frontend && rm -f /tmp/recro-frontend-deploy.tar.gz"
            else
                ssh -o ConnectTimeout=8 $SVR "mkdir -p $REMOTE_PATH/frontend && rm -f $REMOTE_PATH/frontend/main-*.js $REMOTE_PATH/frontend/chunk-*.js $REMOTE_PATH/frontend/styles-*.css && tar -xzf /tmp/recro-frontend-deploy.tar.gz -C $REMOTE_PATH/frontend && rm -f /tmp/recro-frontend-deploy.tar.gz && systemctl reload caddy 2>/dev/null || systemctl restart caddy 2>/dev/null || true"
            fi
            echo "✅ Сервер $SVR успешно обновлен!"
        else
            echo "⚠️ Сервер $SVR временно недоступен по SSH (тайм-аут), пропускаем..."
        fi
    done
    rm -f "$TAR_TMP"
fi

# 2. Сборка и деплой бэкенда
if [ "$MODE" = "backend" ] || [ "$MODE" = "all" ]; then
    echo "⚙️ Сборка Rust бэкенда (release)..."
    cd "$DIR/backend"
    BACKEND_BIN="$DIR/backend/target/release/signal-audio-backend"
    if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 && docker image inspect rust:bookworm >/dev/null 2>&1; then
        echo "🐳 Сборка в rust:bookworm (совместимость GLIBC с Ubuntu/Debian)..."
        mkdir -p /tmp/recro-bookworm-target
        docker run --rm \
            --user "$(id -u):$(id -g)" \
            -e CARGO_HOME=/cargo \
            -e CARGO_TARGET_DIR=/target \
            -v "$HOME/.cargo:/cargo" \
            -v "$DIR/backend:/src" \
            -v /tmp/recro-bookworm-target:/target \
            -w /src \
            rust:bookworm \
            cargo build --release --locked
        BACKEND_BIN="/tmp/recro-bookworm-target/release/signal-audio-backend"
    else
        cargo build --release
        nix-shell -p patchelf --run "patchelf --set-interpreter /lib64/ld-linux-x86-64.so.2 target/release/signal-audio-backend" 2>/dev/null || patchelf --set-interpreter /lib64/ld-linux-x86-64.so.2 target/release/signal-audio-backend 2>/dev/null || true
    fi

    for SVR in "${SERVERS[@]}"; do
        echo "📤 Загрузка бинарника бэкенда на $SVR..."
        if scp -o ConnectTimeout=8 "$BACKEND_BIN" $SVR:$REMOTE_PATH/backend/signal-audio-backend.new; then
            if [ "$SVR" = "bebragnom89" ]; then
                scp -o ConnectTimeout=8 "$DIR/Caddyfile" $SVR:/tmp/Caddyfile 2>/dev/null || true
                ssh -o ConnectTimeout=10 $SVR "chmod +x $REMOTE_PATH/backend/signal-audio-backend.new && mv -f /tmp/Caddyfile /etc/caddy/Caddyfile 2>/dev/null || true && systemctl reload caddy 2>/dev/null || true && systemctl stop recro && mv -f $REMOTE_PATH/backend/signal-audio-backend.new $REMOTE_PATH/backend/signal-audio-backend && systemctl start recro && systemctl status recro --no-pager"
            elif [ "$SVR" = "monoblock" ]; then
                ssh -o ConnectTimeout=10 $SVR "chmod +x $REMOTE_PATH/backend/signal-audio-backend.new && sudo systemctl stop recro && sudo mv -f $REMOTE_PATH/backend/signal-audio-backend.new $REMOTE_PATH/backend/signal-audio-backend && sudo systemctl start recro && sudo systemctl status recro --no-pager"
            else
                ssh -o ConnectTimeout=10 $SVR "chmod 755 $REMOTE_PATH/backend/signal-audio-backend.new && systemctl stop recro && mv -f $REMOTE_PATH/backend/signal-audio-backend.new $REMOTE_PATH/backend/signal-audio-backend && systemctl start recro && systemctl status recro --no-pager"
            fi
            echo "✅ Бэкенд на $SVR перезапущен!"
        else
            echo "⚠️ Сервер $SVR временно недоступен по SSH (тайм-аут), пропускаем..."
        fi
    done
fi

# Smoke-test CORS and health on primary deployed server
PRIMARY_SVR="${SERVERS[0]}"
HEALTH_HEADERS=$(ssh -o BatchMode=yes -o ConnectTimeout=5 "$PRIMARY_SVR" "curl -s -I -H 'Origin: https://recro-player.ru' http://127.0.0.1/api/health" 2>/dev/null || true)
if echo "$HEALTH_HEADERS" | grep -qi "Access-Control-Allow-Origin"; then
    DUP_COUNT=$(echo "$HEALTH_HEADERS" | grep -ci "Access-Control-Allow-Origin" || true)
    if [ "$DUP_COUNT" -gt 1 ]; then
        echo "⚠️ ВНИМАНИЕ: Обнаружены дубликаты CORS заголовков ($DUP_COUNT)!"
    else
        echo "✅ Smoke-test ($PRIMARY_SVR) успешен: CORS заголовок корректен и уникален."
    fi
fi

# 3. Деплой зеркала Vercel
if [ "$MODE" = "vercel" ] || [ "$MODE" = "all" ] || [ "$MODE" = "frontend" ]; then
    echo "☁️ Деплой на Vercel..."
    bash "$DIR/scripts/deploy-vercel.sh"
fi

echo ""
echo "=================================================="
echo "✅ ДЕПЛОЙ УСПЕШНО ЗАВЕРШЕН!"
echo "=================================================="
echo "🌐 Основной домен (Vercel Edge + Render, DNS-only в Cloudflare):"
echo "   👉 https://recro-player.ru"
echo "   👉 https://www.recro-player.ru"
echo ""
echo "☁️ Зеркало Vercel / прямой Render:"
echo "   👉 https://recro-player.vercel.app"
echo "   👉 https://recro.onrender.com"
echo "=================================================="
