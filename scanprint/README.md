# ScanPrint

QR print orders for print shops. A customer scans the shop's QR code, uploads files and picks print options, with no app, login or phone number. The order appears on the shop's dashboard. Files delete themselves.

This is Phase 1. `web/` is React, Vite and TypeScript. `server/` is Node.js and Fastify with Postgres, and any S3-compatible storage (Cloudflare R2 in production).

## Run it locally

Needs Node 22+ and Docker.

```sh
cp .env.example .env
docker compose up -d          # Postgres, storage, ClamAV
npm install
npm run dev:server            # creates the tables, port 3000
npm run dev:web               # open http://localhost:5173/signup
npm run admin:create -- you@example.com   # then open /admin
```

To start without ClamAV while developing, set `SCANNER=stub`. It recognises only the EICAR test file, and production refuses it.

## Tests

```sh
docker compose exec postgres createdb -U scanprint scanprint_test   # once
npm test                      # server tests; they empty the scanprint_test database
```

`npm run test:e2e` runs the 13 acceptance tests in Chromium. First set `APP_ORIGIN=http://localhost:3000` in `.env`, run `npm run build` and `npm start`, and create the admin `admin@example.com` with password `admin password 1` (or set `E2E_ADMIN_EMAIL` and `E2E_ADMIN_PASSWORD`). It needs `pdftoppm` from poppler-utils. Screenshots go to `e2e/output/`.

## Go live

On the Roko server, follow [deploy/README.md](deploy/README.md), which has exact commands. In general:

1. **Cloudflare R2.** Create a private bucket (no public access, no custom domain) and an API token with Object Read & Write on that bucket only. `S3_ENDPOINT` is `https://<account id>.r2.cloudflarestorage.com` and `S3_REGION` is `auto`. Add this CORS policy:

   ```json
   [{ "AllowedOrigins": ["https://scanprint.rokosolutions.in"], "AllowedMethods": ["GET", "PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
   ```

2. **Postgres 14+.** The database user must be allowed to create a role: the first migration makes `scanprint_tenant`, which row-level security restricts to one shop.
3. **ClamAV** on a private address (about 2 GB of memory), with `StreamMaxLength` of at least 30M. This is optional: `SCANNER=off` runs without virus scanning. With `SCANNER=clamav`, if ClamAV is down, new files stay "Checking" and cannot be opened; they are checked again on their own.
4. **Settings.** Everything in `.env.example`, with `NODE_ENV=production` and `APP_ORIGIN=https://scanprint.rokosolutions.in` (also the default when unset). Posters and short links contain this address, so its DNS record and HTTPS certificate must work before shops print posters, and it should not change afterwards. Set `TRUST_PROXY_HOPS` to the number of proxies in front of the server.
5. `npm ci && npm run build && npm start`. The server applies migrations when it starts.

## How things work

- **Limits** (file sizes, rates, times): `server/src/limits.ts`. **Words on screen**: `web/src/strings.ts`.
- **Uploads** go from the browser to storage with a 10-minute link for one key, type and exact size. The server then checks the contents, scans for viruses (unless `SCANNER=off`), counts pages, and copies the bytes it checked to a second key. Shops only ever get links to that copy, so reusing the upload link cannot swap a file after the scan.
- **Auto-delete** runs inside the server every 5 minutes. `npm run cleanup` runs it by hand. Orders left unfinished lose their files 3 days after their last change; uploads never sent are removed after 2 hours. The customer's note is deleted along with the files.
- **Live updates** use Postgres NOTIFY and server-sent events, so more than one server instance works. Browsers fall back to asking every 10 seconds.
- **Forgot password** needs `SMTP_URL`. Shops that signed up with a phone number get a reset link from you: Admin → shop → Create password reset link.
- **Order numbers** run A-1 to A-99, then B-1, and restart at midnight in `TIME_ZONE`.
