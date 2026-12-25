#!/bin/bash
# Optional: turns on virus scanning. Installs ClamAV with its full, self-updating signatures, reachable from this server only.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this as root"; exit 1; }
[ -f /etc/scanprint/scanprint.env ] || { echo "Run 2-configure.sh first"; exit 1; }
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q clamav-daemon clamav-freshclam
setting() { sed -i -E "/^$1 /d" /etc/clamav/clamd.conf; echo "$1 $2" >>/etc/clamav/clamd.conf; }
setting StreamMaxLength 30M
# Updates swap signatures in place. Scans wait a little, but memory use does not double.
setting ConcurrentDatabaseReload no
# On Ubuntu systemd opens clamd's sockets, so the port is set here and not in clamd.conf.
install -d /etc/systemd/system/clamav-daemon.socket.d
printf '[Socket]\nListenStream=127.0.0.1:3310\n' >/etc/systemd/system/clamav-daemon.socket.d/scanprint.conf
systemctl daemon-reload
systemctl enable --now clamav-freshclam
echo "Waiting for the virus signatures (a few minutes the first time)..."
for i in $(seq 90); do
  main=(/var/lib/clamav/main.c[vl]d); daily=(/var/lib/clamav/daily.c[vl]d)
  [ -f "${main[0]}" ] && [ -f "${daily[0]}" ] && break
  [ "$i" = 90 ] && { echo "Signatures did not arrive. See: journalctl -u clamav-freshclam -n 30"; exit 1; }
  sleep 10
done
systemctl stop clamav-daemon.service clamav-daemon.socket
systemctl enable clamav-daemon.socket clamav-daemon.service
systemctl start clamav-daemon.socket clamav-daemon.service
echo "Loading them..."
for i in $(seq 60); do
  answer=$(timeout 5 bash -c 'exec 3<>/dev/tcp/127.0.0.1/3310; printf "nPING\n" >&3; head -1 <&3' 2>/dev/null || true)
  [ "$answer" = PONG ] && { sed -i 's/^SCANNER=.*/SCANNER=clamav/' /etc/scanprint/scanprint.env; systemctl restart scanprint; echo "OK: ClamAV is ready and virus scanning is on"; exit 0; }
  sleep 5
done
echo "ClamAV does not answer. See: journalctl -u clamav-daemon -n 30"; exit 1
