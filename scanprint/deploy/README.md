# Deploying ScanPrint on the Roko server

For Ubuntu 24.04 with aaPanel, nginx on ports 80 and 443, and PostgreSQL 18 on port 5432. Run everything as `root`. Go on to the next step only after a line that starts with `OK`.

ScanPrint stays separate from the other apps: its own system user, folder (`/opt/scanprint`), database, service, local port (4300) and nginx file. Nothing here restarts nginx, PostgreSQL, Docker or the other apps; nginx is only reloaded.

## 1. Get the code

```bash
id scanprint >/dev/null 2>&1 || /usr/sbin/useradd --system --home-dir /opt/scanprint --shell /usr/sbin/nologin scanprint
/usr/bin/install -d -o scanprint -g scanprint -m 755 /opt/scanprint
[ -d /opt/scanprint/node ] || /usr/bin/cp -a /www/server/nodejs/v22.22.3 /opt/scanprint/node
/usr/bin/install -d -o scanprint -g scanprint -m 700 /opt/scanprint/.ssh
[ -f /opt/scanprint/.ssh/id_ed25519 ] || /usr/sbin/runuser -u scanprint -- /usr/bin/ssh-keygen -q -t ed25519 -N '' -C scanprint-server -f /opt/scanprint/.ssh/id_ed25519
/opt/scanprint/node/bin/node --version
/usr/bin/cat /opt/scanprint/.ssh/id_ed25519.pub
```

It prints a Node version and one line starting with `ssh-ed25519`. That line is a public key and safe to copy. Add it at https://github.com/witalks26/smartprinter/settings/keys → Add deploy key, and leave "Allow write access" off. Then:

```bash
cd /opt/scanprint && /usr/sbin/runuser -u scanprint -- /usr/bin/env HOME=/opt/scanprint GIT_SSH_COMMAND='/usr/bin/ssh -o StrictHostKeyChecking=accept-new' /usr/bin/git clone --branch claude/eager-carson-frm18z git@github.com:witalks26/smartprinter.git /opt/scanprint/repo && echo "OK: code is here"
```

## 2. Build it

```bash
/bin/bash /opt/scanprint/repo/scanprint/deploy/1-build.sh
```

## 3. Database and R2 keys

Asks for the R2 address, bucket name, Access Key ID and Secret Access Key. The two keys stay hidden while you paste them. They are saved only in `/etc/scanprint/scanprint.env`. To change them later, run this again and then step 4.

```bash
/bin/bash /opt/scanprint/repo/scanprint/deploy/2-configure.sh
```

In Cloudflare, open the bucket → Settings → CORS policy, and save:

```json
[{ "AllowedOrigins": ["https://scanprint.rokosolutions.in"], "AllowedMethods": ["GET", "PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
```

## 4. Start the service

```bash
/bin/bash /opt/scanprint/repo/scanprint/deploy/3-service.sh
```

## 5. HTTPS

Adds one nginx file and gets a free Let's Encrypt certificate (running it accepts their terms of service). If nginx does not accept the file, it is removed again.

```bash
/bin/bash /opt/scanprint/repo/scanprint/deploy/4-https.sh
```

## 6. Your admin login

Put in your own email. It asks for a password of at least 12 characters, which is visible while you type.

```bash
cd /opt/scanprint && /usr/sbin/runuser -u scanprint -- /opt/scanprint/node/bin/node --env-file=/etc/scanprint/scanprint.env /opt/scanprint/repo/scanprint/server/dist/cli/createAdmin.js YOUR-EMAIL
```

## 7. Check everything

Tests the database, R2 (upload, download, privacy, delete, CORS), and shows that virus scanning is off. It ends with `Everything is ready`, or says what to fix. It never prints keys.

```bash
cd /opt/scanprint && /usr/sbin/runuser -u scanprint -- /opt/scanprint/node/bin/node --env-file=/etc/scanprint/scanprint.env /opt/scanprint/repo/scanprint/server/dist/cli/checkSetup.js
```

Then open https://scanprint.rokosolutions.in/signup on a phone, and check that Leader365 and the voice apps still open.

## Later

**Update to the latest code** (back up the database first if the update changes it):

```bash
cd /opt/scanprint/repo && /usr/sbin/runuser -u scanprint -- /usr/bin/env HOME=/opt/scanprint /usr/bin/git pull --ff-only && /bin/bash /opt/scanprint/repo/scanprint/deploy/1-build.sh && /bin/bash /opt/scanprint/repo/scanprint/deploy/3-service.sh
```

**See what the app reports:** `/usr/bin/journalctl -u scanprint -n 50 --no-pager`

**Back up the database:** `/usr/sbin/runuser -u postgres -- /usr/bin/pg_dump -p 5432 -Fc scanprint > /root/scanprint-$(/usr/bin/date +%F).dump`

**Take ScanPrint offline** (keeps its data; steps 4 and 5 bring it back):

```bash
/usr/bin/systemctl disable --now scanprint
/usr/bin/rm -f /etc/nginx/conf.d/scanprint.rokosolutions.in.conf /etc/nginx/sites-enabled/scanprint.rokosolutions.in.conf /www/server/panel/vhost/nginx/scanprint.rokosolutions.in.conf
/usr/local/sbin/scanprint-nginx reload
```

**Turn on virus scanning.** It is off: file types are still checked, but a virus inside a real PDF or Office file is not found, and the dashboard marks files "Not virus-checked". ClamAV needs about 1.5 GB of memory. New files are scanned from then on; files that arrived earlier are not.

```bash
/bin/bash /opt/scanprint/repo/scanprint/deploy/clamav.sh
```

**Turn it off again:**

```bash
/usr/bin/systemctl disable --now clamav-daemon.socket clamav-daemon.service
/usr/bin/rm -f /etc/systemd/system/clamav-daemon.socket.d/scanprint.conf
/usr/bin/sed -i 's/^SCANNER=.*/SCANNER=off/' /etc/scanprint/scanprint.env
/usr/bin/systemctl restart scanprint
```
