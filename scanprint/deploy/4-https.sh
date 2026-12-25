#!/bin/bash
# Adds one site file for scanprint.rokosolutions.in to the nginx that is already running, and gets
# its certificate. Other sites' files are not changed. If nginx rejects the file, it is taken out again.
set -euo pipefail
NAME=scanprint.rokosolutions.in
WEBROOT=/var/www/scanprint-acme
[ "$(id -u)" = 0 ] || { echo "Run this as root"; exit 1; }
curl -fsS -m 5 --noproxy '*' http://127.0.0.1:4300/healthz >/dev/null || { echo "ScanPrint is not running. Do 3-service.sh first"; exit 1; }

# Finds the nginx that owns port 443. Searching by name could pick one inside a Docker container.
install -m 755 /dev/stdin /usr/local/sbin/scanprint-nginx <<'HELPER'
#!/bin/bash
# Made by ScanPrint. "pid" prints the main process of the nginx on port 443, "reload" reloads it.
for p in $(ss -ltnpH 'sport = :443' | grep -o '"nginx",pid=[0-9]*' | cut -d= -f2 | sort -un); do
  if tr '\0' ' ' <"/proc/$p/cmdline" | grep -q '^nginx: master process'; then
    if [ "$1" = reload ]; then kill -HUP "$p"; else echo "$p"; fi
    exit
  fi
done
echo "no nginx on port 443" >&2; exit 1
HELPER
MASTER=$(/usr/local/sbin/scanprint-nginx pid)
NGINX=$(readlink "/proc/$MASTER/exe"); NGINX=${NGINX% (deleted)}
ARGS=()
CONF=$(tr '\0' ' ' <"/proc/$MASTER/cmdline" | sed -nE 's/.* -c +([^ ]+).*/\1/p')
[ -z "$CONF" ] || ARGS=(-c "$CONF")
"$NGINX" "${ARGS[@]}" -t 2>/dev/null || { echo "nginx already reports a problem, so nothing was changed. See: $NGINX ${ARGS[*]} -t"; exit 1; }
DUMP=$("$NGINX" "${ARGS[@]}" -T 2>/dev/null)
DIR=
for d in /www/server/panel/vhost/nginx /etc/nginx/conf.d /etc/nginx/sites-enabled; do
  if grep -qE "^[[:space:]]*include[[:space:]]+\"?$d/\*(\.conf)?\"?;" <<<"$DUMP"; then DIR=$d; break; fi
done
[ "$DIR" ] || { echo "Could not tell where nginx keeps its sites. Nothing was changed. Its include lines are:"; grep -E '^[[:space:]]*include' <<<"$DUMP" | sort -u; exit 1; }
SITE=$DIR/$NAME.conf
if grep -qE "server_name[^;]*[[:space:]]${NAME}[ ;]" <<<"$DUMP" && ! grep -qs 'Made by ScanPrint' "$SITE"; then
  echo "Another nginx file already uses $NAME. Nothing was changed."; exit 1
fi
echo "Running nginx: $NGINX ${ARGS[*]}"; echo "Site file: $SITE"

apply() {
  local keep=; [ -f "$SITE" ] && { keep=$(mktemp); cp "$SITE" "$keep"; }
  cat >"$SITE"
  if ! "$NGINX" "${ARGS[@]}" -t; then
    if [ "$keep" ]; then cp "$keep" "$SITE"; else rm -f "$SITE"; fi
    echo "nginx did not accept the site file, so it was undone. Other sites are not affected."; exit 1
  fi
  [ -z "$keep" ] || rm -f "$keep"
  /usr/local/sbin/scanprint-nginx reload
  sleep 2
}
HTTP="# Made by ScanPrint (deploy/4-https.sh)
server {
    listen 80;
    server_name $NAME;
    access_log off;
    location ^~ /.well-known/acme-challenge/ { root $WEBROOT; }
    location / { return 301 https://$NAME\$request_uri; }
}"
CERT=/etc/letsencrypt/live/$NAME
install -d -m 755 "$WEBROOT"
if [ ! -f "$CERT/fullchain.pem" ]; then
  apply <<<"$HTTP"
  certbot certonly --non-interactive --agree-tos --register-unsafely-without-email --cert-name "$NAME" \
    --webroot -w "$WEBROOT" -d "$NAME" --deploy-hook "/usr/local/sbin/scanprint-nginx reload"
fi
apply <<SITEFILE
$HTTP
server {
    listen 443 ssl;
    server_name $NAME;
    ssl_certificate $CERT/fullchain.pem;
    ssl_certificate_key $CERT/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    # Customers' status links are secret, so addresses are not logged.
    access_log off;
    error_log /var/log/scanprint-nginx.log crit;
    client_max_body_size 1m; # files go straight to R2, not through here
    location / {
        proxy_pass http://127.0.0.1:4300;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host \$host;
        # Replaced, not added to, so a visitor cannot fake an address.
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 1h; # live order updates stay open
    }
}
SITEFILE
systemctl is-active -q certbot.timer || echo "NOTE: certbot.timer is not running, so certificates may not renew. Tell the developer."
curl -fsS -m 10 --noproxy '*' --resolve "$NAME:443:127.0.0.1" "https://$NAME/healthz" >/dev/null \
  || { echo "The site file is in place, but https://$NAME does not answer correctly yet"; exit 1; }
echo "OK: https://$NAME works"
