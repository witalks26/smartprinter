# Deploying on the Roko server

For Ubuntu 24.04 with aaPanel, nginx on ports 80 and 443, and PostgreSQL 15 or newer on port 5432. Run everything as `root`. Go on to the next step only after a line that starts with `OK`.

The app stays separate from ScanPrint and the others: its own system user, folder (`/www/wwwroot/signage`), database, service, local port (4400) and nginx file. Do not add this folder as a website in aaPanel. Nothing here restarts nginx, PostgreSQL or the other apps; nginx is only reloaded.

## Before you start

1. **Web address.** Choose a subdomain, for example `signage.rokosolutions.in`, and add a DNS `A` record that points it at this server.
2. **R2 bucket.** In Cloudflare, create a new private bucket, for example `signage-videos` (not the ScanPrint one), and an API token with Object Read & Write on that bucket only. In the bucket → Settings → CORS policy, save this with your own address:

   ```json
   [{ "AllowedOrigins": ["https://signage.rokosolutions.in"], "AllowedMethods": ["GET", "PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
   ```

## 1. Get the code

```bash
id signage >/dev/null 2>&1 || /usr/sbin/useradd --system --home-dir /www/wwwroot/signage --shell /usr/sbin/nologin signage
/usr/bin/install -d -o signage -g signage -m 755 /www/wwwroot/signage
[ -d /www/wwwroot/signage/node ] || /usr/bin/cp -a /www/server/nodejs/v22.22.3 /www/wwwroot/signage/node
/usr/bin/install -d -o signage -g signage -m 700 /www/wwwroot/signage/.ssh
[ -f /www/wwwroot/signage/.ssh/id_ed25519 ] || /usr/sbin/runuser -u signage -- /usr/bin/ssh-keygen -q -t ed25519 -N '' -C signage-server -f /www/wwwroot/signage/.ssh/id_ed25519
/www/wwwroot/signage/node/bin/node --version
/usr/bin/cat /www/wwwroot/signage/.ssh/id_ed25519.pub
```

It prints a Node version and one line starting with `ssh-ed25519`. That line is a public key and safe to copy. Add it at https://github.com/witalks26/smartprinter/settings/keys → Add deploy key, and leave "Allow write access" off. Then:

```bash
cd /www/wwwroot/signage && /usr/sbin/runuser -u signage -- /usr/bin/env HOME=/www/wwwroot/signage GIT_SSH_COMMAND='/usr/bin/ssh -o StrictHostKeyChecking=accept-new' /usr/bin/git clone --branch claude/dreamy-hypatia-cz8lkj git@github.com:witalks26/smartprinter.git /www/wwwroot/signage/repo && echo "OK: code is here"
```

## 2. Build it

Installs ffmpeg if it is missing.

```bash
/bin/bash /www/wwwroot/signage/repo/digital-signage/deploy/1-build.sh
```

## 3. Web address, database and R2 keys

Asks for the web address, R2 address, bucket name and two keys. The keys stay hidden while you paste them, and are saved only in `/etc/signage/signage.env`. To change them later, run this again and then step 4.

```bash
/bin/bash /www/wwwroot/signage/repo/digital-signage/deploy/2-configure.sh
```

## 4. Start the service

```bash
/bin/bash /www/wwwroot/signage/repo/digital-signage/deploy/3-service.sh
```

## 5. HTTPS

Adds one nginx file and gets a free Let's Encrypt certificate (running it accepts their terms of service). If nginx does not accept the file, it is removed again.

```bash
/bin/bash /www/wwwroot/signage/repo/digital-signage/deploy/4-https.sh
```

## 6. Your admin login

Put in your own email. It asks for a password of at least 12 characters, which is visible while you type.

```bash
cd /www/wwwroot/signage && /usr/sbin/runuser -u signage -- /www/wwwroot/signage/node/bin/node --env-file=/etc/signage/signage.env /www/wwwroot/signage/repo/digital-signage/server/dist/cli/createAdmin.js YOUR-EMAIL
```

## 7. Check everything

Tests the database, R2 (upload, download, privacy, delete, CORS) and ffmpeg. It ends with `Everything is ready`, or says what to fix. It never prints keys.

```bash
cd /www/wwwroot/signage && /usr/sbin/runuser -u signage -- /www/wwwroot/signage/node/bin/node --env-file=/etc/signage/signage.env /www/wwwroot/signage/repo/digital-signage/server/dist/cli/checkSetup.js
```

Then open `/signup` at your web address on a phone, add a screen and upload a video. Check that ScanPrint and the other apps still open.

## 8. The player APK for the TV boxes

Can also be built on any other Linux computer. Use your own web address. The first run downloads about 1 GB and needs 2 GB of free memory.

```bash
/usr/bin/apt-get install -y openjdk-17-jdk-headless unzip curl && /bin/bash /www/wwwroot/signage/repo/digital-signage/player/build-apk.sh https://signage.rokosolutions.in
```

It ends with `OK:` and the full path of the APK, which you can download in aaPanel → Files. Back up `/root/signage-player/signing.jks` and `/root/signage-player/signing.properties`. How to install it on a box: [player/README.md](../player/README.md).

## Later

**Update to the latest code** (back up the database first if the update changes it):

```bash
cd /www/wwwroot/signage/repo && /usr/sbin/runuser -u signage -- /usr/bin/env HOME=/www/wwwroot/signage /usr/bin/git pull --ff-only && /bin/bash /www/wwwroot/signage/repo/digital-signage/deploy/1-build.sh && /bin/bash /www/wwwroot/signage/repo/digital-signage/deploy/3-service.sh
```

**See what the app reports:** `/usr/bin/journalctl -u signage -n 50 --no-pager`

**Back up the database:** `/usr/sbin/runuser -u postgres -- /usr/bin/pg_dump -p 5432 -Fc signage > /root/signage-$(/usr/bin/date +%F).dump`

**Take it offline** (keeps its data; steps 4 and 5 bring it back; use your own address):

```bash
/usr/bin/systemctl disable --now signage
/usr/bin/rm -f /etc/nginx/conf.d/signage.rokosolutions.in.conf /etc/nginx/sites-enabled/signage.rokosolutions.in.conf /www/server/panel/vhost/nginx/signage.rokosolutions.in.conf
/usr/local/sbin/signage-nginx reload
```
