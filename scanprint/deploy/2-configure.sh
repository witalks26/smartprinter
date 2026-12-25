#!/bin/bash
# Creates ScanPrint's own database and its settings file, asking for the R2 details.
# Safe to run again, for example to change the R2 keys.
set -euo pipefail
FILE=/etc/scanprint/scanprint.env
[ "$(id -u)" = 0 ] || { echo "Run this as root"; exit 1; }
cd /

old() { [ -f "$FILE" ] && sed -n "s/^$1=//p" "$FILE" || true; }
ask() { # name, question, pattern, hidden
  local value
  while :; do
    if [ "${4:-}" ]; then read -rsp "$2 (hidden while you paste): " value; echo; else read -rp "$2: " value; fi
    value=$(tr -d '[:space:]' <<<"$value")
    [[ $value =~ $3 ]] && break
    echo "  That does not look right. Try again."
  done
  printf -v "$1" %s "$value"
}
echo "Cloudflare R2 details. They are saved only in $FILE on this server."
ask ENDPOINT "S3 API address, like https://<account id>.r2.cloudflarestorage.com" '^https://[a-z0-9.-]+\.r2\.cloudflarestorage\.com(/.*)?$'
ENDPOINT=$(cut -d/ -f1-3 <<<"$ENDPOINT") # Cloudflare sometimes shows it with the bucket name at the end
ask BUCKET "Bucket name" '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
ask KEY "Access Key ID" '^[A-Za-z0-9]{16,128}$' hidden
ask SECRET "Secret Access Key" '^[A-Za-z0-9/+=_-]{32,256}$' hidden

DB_PASSWORD=$(old DATABASE_URL | sed -E 's#^postgres://scanprint:([^@]*)@.*#\1#')
[ "$DB_PASSWORD" ] || DB_PASSWORD=$(openssl rand -hex 24)
APP_SECRET=$(old APP_SECRET)
[ "$APP_SECRET" ] || APP_SECRET=$(openssl rand -hex 32)

# Virus scanning is on only after the optional clamav.sh has set it up.
SCANNER=off
[ ! -f /etc/systemd/system/clamav-daemon.socket.d/scanprint.conf ] || SCANNER=clamav

# An ordinary role that owns one database and has no rights over the others.
runuser -u postgres -- psql -p 5432 -v ON_ERROR_STOP=1 -q <<SQL
SELECT 'CREATE ROLE scanprint LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scanprint') \gexec
SELECT 'CREATE ROLE scanprint_tenant NOLOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scanprint_tenant') \gexec
GRANT scanprint_tenant TO scanprint WITH ADMIN OPTION;
ALTER ROLE scanprint PASSWORD '$DB_PASSWORD';
SELECT 'CREATE DATABASE scanprint OWNER scanprint' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'scanprint') \gexec
REVOKE CONNECT ON DATABASE scanprint FROM PUBLIC;
SQL

install -d -m 750 -o root -g scanprint /etc/scanprint
TMP=$(mktemp /etc/scanprint/.new.XXXXXX)
cat >"$TMP" <<ENV
NODE_ENV=production
HOST=127.0.0.1
PORT=4300
APP_ORIGIN=https://scanprint.rokosolutions.in
TRUST_PROXY_HOPS=1
DATABASE_URL=postgres://scanprint:$DB_PASSWORD@127.0.0.1:5432/scanprint
APP_SECRET=$APP_SECRET
S3_ENDPOINT=$ENDPOINT
S3_REGION=auto
S3_BUCKET=$BUCKET
S3_ACCESS_KEY_ID=$KEY
S3_SECRET_ACCESS_KEY=$SECRET
SCANNER=$SCANNER
CLAMAV_HOST=127.0.0.1
CLAMAV_PORT=3310
TIME_ZONE=Asia/Kolkata
SMTP_URL=$(old SMTP_URL)
MAIL_FROM=$(old MAIL_FROM)
ENV
chown root:scanprint "$TMP" && chmod 640 "$TMP" && mv "$TMP" "$FILE"
echo "OK: database ready, settings saved in $FILE"
