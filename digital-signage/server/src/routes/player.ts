import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { randomToken, rateLimit, sha256, visitorKey } from '../auth.js'
import type { Context } from '../context.js'
import { ApiError } from '../errors.js'
import { limits } from '../limits.js'
import { PAIRING_CODE } from '../pairing.js'
import { RUNNING } from '../runDates.js'

/**
 * The API of the player app on the TV box. Names are snake_case, as in the build brief.
 * README.md explains how a player should use it.
 */
export async function playerRoutes(app: FastifyInstance, ctx: Context) {
  const { db, storage, cfg } = ctx

  /** A device token belongs to exactly one screen; nothing in the request can choose another. */
  const requireScreen = async (req: FastifyRequest) => {
    const token = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1]
    if (!token) throw new ApiError(401, 'unpaired')
    const { rows } = await db.system.query(
      `SELECT s.id, s.agent_id, a.status = 'active' AS active FROM screens s JOIN agents a ON a.id = s.agent_id
       WHERE s.device_token_hash = $1 AND s.deleted_at IS NULL`, [sha256(token)])
    if (!rows[0]) throw new ApiError(401, 'unpaired')
    return rows[0] as { id: string; agent_id: string; active: boolean }
  }

  app.post('/api/player/pair', async (req) => {
    await rateLimit(ctx, `pair:${visitorKey(cfg, req)}`, limits.rates.pairPerIp)
    const body = z.object({
      code: z.string().max(20).transform((c) => c.toUpperCase().replace(/[\s-]/g, '')),
      device_info: z.record(z.string().max(50), z.union([z.string().max(200), z.number(), z.boolean()]))
        .refine((d) => Object.keys(d).length <= 20).default({}),
    }).parse(req.body)
    if (!PAIRING_CODE.test(body.code)) throw new ApiError(400, 'bad_code')
    const token = randomToken()
    // One statement checks and clears the code, so two boxes can never both use it.
    const { rows } = await db.system.query(
      `UPDATE screens s SET device_token_hash = $2, device_info = $3, paired_at = now(), last_seen_at = now(),
         pairing_code = NULL, pairing_code_expires_at = NULL
       FROM agents a
       WHERE s.pairing_code = $1 AND s.pairing_code_expires_at > now() AND s.deleted_at IS NULL
         AND a.id = s.agent_id AND a.status = 'active'
       RETURNING s.id, s.name, s.orientation, a.sync_interval_sec`,
      [body.code, sha256(token), JSON.stringify(body.device_info)])
    const screen = rows[0]
    if (!screen) throw new ApiError(400, 'bad_code')
    return {
      screen_id: screen.id, screen_name: screen.name, orientation: screen.orientation,
      sync_interval_sec: screen.sync_interval_sec, device_token: token,
    }
  })

  app.get('/api/player/playlist', async (req, reply) => {
    const device = await requireScreen(req)
    const { version } = z.object({ version: z.coerce.number().int().optional() }).parse(req.query)
    await ctx.runDates.catchUp()
    const result = await db.forAgent(device.agent_id, async (sql) => {
      // The version is read before the list. A change in between then only causes one extra fetch.
      const { rows } = await sql.query(
        `SELECT s.*, a.sync_interval_sec FROM screens s JOIN agents a ON a.id = s.agent_id WHERE s.id = $1`, [device.id])
      const screen = rows[0]
      if (screen.playlist_version === version) return null
      const { rows: videos } = await sql.query(
        `SELECT v.* FROM screen_videos sv JOIN videos v ON v.id = sv.video_id
         WHERE sv.screen_id = $1 AND $3 AND v.status = 'ready' AND v.deleted_at IS NULL AND ${RUNNING('v', '$2')}
         ORDER BY sv.position`, [device.id, cfg.TIME_ZONE, device.active])
      return { screen, videos }
    })
    if (!result) return reply.code(304).send()
    const { screen, videos } = result
    return {
      screen_id: screen.id, screen_name: screen.name, playlist_version: screen.playlist_version,
      sync_interval_sec: screen.sync_interval_sec, muted: screen.muted, orientation: screen.orientation,
      time_zone: cfg.TIME_ZONE, server_time: new Date().toISOString(),
      items: await Promise.all(videos.map(async (v) => ({
        video_id: v.id, sha256: v.sha256, size_bytes: v.size_bytes, duration_sec: v.duration_sec, width: v.width, height: v.height,
        run_from: v.run_from, run_until: v.run_until, // so a box without internet can stop the ad on time too
        url: await storage.downloadUrl(v.storage_key, 'video/mp4'),
      }))),
    }
  })

  app.post('/api/player/heartbeat', async (req) => {
    const device = await requireScreen(req)
    const body = z.object({
      now_playing_video_id: z.uuid().nullable().default(null),
      app_version: z.string().max(50).nullable().default(null),
      free_storage_bytes: z.number().int().min(0).nullable().default(null),
      last_sync_at: z.iso.datetime({ offset: true }).nullable().default(null),
      last_error: z.string().max(500).nullable().default(null),
    }).parse(req.body)
    return db.forAgent(device.agent_id, async (sql) => {
      const { rows } = await sql.query(
        `UPDATE screens SET last_seen_at = now(), now_playing_video_id = (SELECT id FROM videos WHERE id = $2),
           app_version = $3, free_storage_bytes = $4, last_sync_at = $5, last_error = $6
         WHERE id = $1 RETURNING playlist_version`,
        [device.id, body.now_playing_video_id, body.app_version, body.free_storage_bytes, body.last_sync_at, body.last_error])
      return { playlist_version: rows[0].playlist_version, server_time: new Date().toISOString() }
    })
  })

  // Proof of play. Sending the same batch twice is safe.
  app.post('/api/player/plays', { bodyLimit: 256 * 1024 }, async (req) => {
    const device = await requireScreen(req)
    const { plays } = z.object({
      plays: z.array(z.object({
        video_id: z.uuid(),
        started_at: z.iso.datetime({ offset: true }),
        duration_sec: z.number().min(0).max(limits.video.maxSeconds * 2),
      })).max(limits.maxPlaysPerBatch),
    }).parse(req.body)
    return db.forAgent(device.agent_id, async (sql) => {
      // Skipped: videos that are not this agent's, and times from a box whose clock is wrong.
      const { rowCount } = await sql.query(
        `INSERT INTO plays (agent_id, screen_id, video_id, started_at, duration_sec)
         SELECT s.agent_id, s.id, v.id, p.started_at, p.duration_sec
         FROM jsonb_to_recordset($2::jsonb) AS p(video_id uuid, started_at timestamptz, duration_sec double precision)
         JOIN screens s ON s.id = $1 JOIN videos v ON v.id = p.video_id
         WHERE p.started_at >= s.created_at AND p.started_at <= now() + make_interval(secs => $3)
         ON CONFLICT DO NOTHING`,
        [device.id, JSON.stringify(plays), limits.clockSkewSeconds])
      return { stored: rowCount, skipped: plays.length - rowCount! }
    })
  })
}
