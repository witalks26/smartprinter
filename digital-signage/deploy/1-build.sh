#!/bin/bash
# Builds the app as the "signage" user. Also used for updates.
set -euo pipefail
APP=/www/wwwroot/signage/repo/digital-signage
[ "$(id -u)" = 0 ] || { echo "Run this as root"; exit 1; }
[ -x /www/wwwroot/signage/node/bin/node ] || { echo "Node is missing: do step 1 of deploy/README.md first"; exit 1; }
if ! command -v ffprobe >/dev/null || ! command -v ffmpeg >/dev/null; then
  apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q ffmpeg # reads the uploaded videos
fi
chown -R signage:signage /www/wwwroot/signage/repo
cd "$APP"
# aaPanel's Node keeps its npm cache in a shared folder that only root can write to, so this uses its own.
runuser -u signage -- env -i HOME=/www/wwwroot/signage PATH=/www/wwwroot/signage/node/bin:/usr/bin:/bin \
  npm_config_cache=/www/wwwroot/signage/.npm PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 bash -c 'npm ci --no-audit --no-fund && npm run build'
[ -f "$APP/server/dist/main.js" ] && [ -f "$APP/web/dist/index.html" ] && echo "OK: Signage is built"
