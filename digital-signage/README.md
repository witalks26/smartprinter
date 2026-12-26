# Digital signage

Screen advertising for agents who rent out LED and LCD screens. An agent adds areas and screens, uploads ad videos, and chooses what plays on each screen. Ads start and stop by themselves on their booked days, and every play is recorded.

This is Phase 1: the agent panel, the platform admin, and the API for the player app. The Android player is Phase 2. It is separate from ScanPrint in this repository and shares no code, database or bucket with it.

`web/` is React, Vite and TypeScript. `server/` is Node.js and Fastify with Postgres, Cloudflare R2 (or any S3-compatible storage) and ffmpeg.

## Run it locally

Needs Node 22+, Docker and ffmpeg.

```sh
cp .env.example .env
docker compose up -d          # Postgres and storage
npm install
npm run dev:server            # creates the tables, port 3000
npm run dev:web               # open http://localhost:5173/signup
npm run admin:create -- you@example.com   # then open /admin
```

## Tests

```sh
docker compose exec postgres createdb -U signage signage_test   # once
npm test                      # server tests; they empty the signage_test database
```

`npm run test:e2e` goes through the panel in Chromium at phone size. First set `APP_ORIGIN=http://localhost:3000` in `.env`, run `npm run build` and `npm start`, and create the admin `admin@example.com` with password `admin password 1` (or set `E2E_ADMIN_EMAIL` and `E2E_ADMIN_PASSWORD`). Screenshots go to `e2e/output/`. Set `E2E_CHROMIUM` to use a Chromium that is already installed.

## Go live

On the Roko server, follow [deploy/README.md](deploy/README.md). Needs Postgres 15+, a private R2 bucket, and ffmpeg.

## How things work

- **On a phone** the panel looks like an app: tabs at the bottom, forms that slide up, and "Add to Home screen" opens it full screen.
- **Limits** (video format, sizes, rates, times): `server/src/limits.ts`. **Words on screen**: `web/src/strings.ts`.
- **Agents are kept apart** three times: the agent comes only from the session, every request runs as a database role that row-level security limits to that agent, and links between tables include the agent's id.
- **Uploads** go from the browser to storage in 8 MB parts, so a weak connection repeats one part and not the whole video. The server then reads the real format with ffprobe, takes a sha256 and makes a thumbnail. Once an upload is finished its links stop working, so a checked video cannot be swapped.
- **Run dates** include both days, in `TIME_ZONE`. The server leaves out videos outside their dates whenever it sends a playlist, and raises `playlist_version` on the day an ad starts or ends. A server that was off at midnight catches up.
- **Deleting** a video removes its files. Its name stays in the database, as do deleted screens, so play records remain complete.
- **Forgot password** needs `SMTP_URL`. Agents who signed up with a phone number get a reset link from Admin → agent → Create password reset link.

## Player API (for Phase 2)

Everything except `pair` needs `Authorization: Bearer <device_token>`. A `401 {"error":"unpaired"}` means the screen was unpaired: clear the cache and show the pairing screen.

| Call | Send | Answer |
| --- | --- | --- |
| `POST /api/player/pair` | `code`, `device_info` (flat object, up to 20 values) | `device_token`, `screen_id`, `screen_name`, `orientation`, `sync_interval_sec`. Bad, used or expired code: `400 bad_code`. 10 tries per 10 minutes per address, then `429`. |
| `GET /api/player/playlist?version=N` | the last `playlist_version`, or nothing to get fresh links | `304` when unchanged, otherwise the settings and `items` in order: `video_id`, `sha256`, `size_bytes`, `duration_sec`, `width`, `height`, `run_from`, `run_until`, `url` (works 6 hours, supports resume) |
| `POST /api/player/heartbeat` | `now_playing_video_id`, `app_version`, `free_storage_bytes`, `last_sync_at`, `last_error` (all optional) | `playlist_version`, `server_time` |
| `POST /api/player/plays` | `plays`: up to 500 of `video_id`, `started_at` (ISO time with zone), `duration_sec` | `stored`, `skipped` |

What the player has to do:

- **Stop ended ads while offline.** The server cannot reach a box without internet, so the player must check `run_from` and `run_until` (both days included, in `time_zone`) before playing each video.
- **Correct its clock.** Cheap boxes start with a wrong date after a power cut. Use `server_time`, because plays dated in the future or before the screen existed are skipped.
- **Delete a batch of plays only after a 200.** Sending it again is safe: the same play is stored once.
