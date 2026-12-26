#!/bin/bash
# Installs or restarts the Signage service, on 127.0.0.1:4400.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this as root"; exit 1; }
[ -f /etc/signage/signage.env ] || { echo "Run 2-configure.sh first"; exit 1; }
if ! systemctl is-active -q signage && ss -ltn | grep -q ':4400 '; then echo "Port 4400 is taken by another program. Stopping here."; exit 1; fi
install -m 644 "$(dirname "$0")/signage.service" /etc/systemd/system/signage.service
systemctl daemon-reload
systemctl enable signage
systemctl restart signage
for _ in $(seq 20); do
  curl -fsS -m 3 --noproxy '*' http://127.0.0.1:4400/healthz >/dev/null 2>&1 && { echo "OK: Signage is running"; exit 0; }
  sleep 1
done
echo "Signage did not start. See: journalctl -u signage -n 30"; exit 1
