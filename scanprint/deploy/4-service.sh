#!/bin/bash
# Installs or restarts the ScanPrint service, on 127.0.0.1:4300.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this as root"; exit 1; }
[ -f /etc/scanprint/scanprint.env ] || { echo "Run 2-configure.sh first"; exit 1; }
if ! systemctl is-active -q scanprint && ss -ltn | grep -q ':4300 '; then echo "Port 4300 is taken by another program. Stopping here."; exit 1; fi
install -m 644 "$(dirname "$0")/scanprint.service" /etc/systemd/system/scanprint.service
systemctl daemon-reload
systemctl enable scanprint
systemctl restart scanprint
for _ in $(seq 20); do
  curl -fsS -m 3 --noproxy '*' http://127.0.0.1:4300/healthz >/dev/null 2>&1 && { echo "OK: ScanPrint is running"; exit 0; }
  sleep 1
done
echo "ScanPrint did not start. See: journalctl -u scanprint -n 30"; exit 1
