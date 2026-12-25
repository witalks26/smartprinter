#!/bin/bash
# Builds the app as the "scanprint" user. Also used for updates.
set -euo pipefail
APP=/www/wwwroot/scanprint/repo/scanprint
[ "$(id -u)" = 0 ] || { echo "Run this as root"; exit 1; }
[ -x /www/wwwroot/scanprint/node/bin/node ] || { echo "Node is missing: do step 1 of deploy/README.md first"; exit 1; }
chown -R scanprint:scanprint /www/wwwroot/scanprint/repo
cd "$APP"
runuser -u scanprint -- env -i HOME=/www/wwwroot/scanprint PATH=/www/wwwroot/scanprint/node/bin:/usr/bin:/bin \
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 bash -c 'npm ci --no-audit --no-fund && npm run build'
[ -f "$APP/server/dist/main.js" ] && [ -f "$APP/web/dist/index.html" ] && echo "OK: ScanPrint is built"
