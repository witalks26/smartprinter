import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { asAgent, rateLimit, requireSession } from '../auth.js'
import { deleteFiles } from '../cleanup.js'
import type { Context } from '../context.js'
import { ApiError, notFound } from '../errors.js'
import { day, idParam, text } from '../fields.js'
import { limits } from '../limits.js'
import { bumpScreens, screensUsing } from '../playlists.js'
import { partsOf, videoKey } from '../storage.js'

/** SQL for the bytes an agent uses, counting uploads still on their way. Needs "agents" in the query. */
export const STORAGE_USED = `(SELECT coalesce(sum(u.size_bytes), 0)::bigint FROM videos u
  WHERE u.agent_id = agents.id AND u.deleted_at IS NULL AND u.status <> 'rejected')`

/** timeZone is the number of the query parameter that holds it, like "$2". */
export const VIDEO_COLUMNS = (timeZone: string) => {
  const today = `(now() AT TIME ZONE ${timeZone})::date`
  return `v.id, v.title, v.advertiser_name, v.run_from, v.run_until, v.size_bytes, v.duration_sec, v.width, v.height, v.codec,
    v.status, v.reject_reason, v.thumb_key, v.created_at,
    CASE WHEN v.run_until < ${today} THEN 'ended' WHEN v.run_from > ${today} THEN 'upcoming' ELSE 'running' END AS run_state`
}

export const videoView = async (ctx: Context, v: Record<string, any>) => ({
  id: v.id, title: v.title, advertiserName: v.advertiser_name, runFrom: v.run_from, runUntil: v.run_until, runState: v.run_state,
  sizeBytes: v.size_bytes, durationSec: v.duration_sec, width: v.width, height: v.height, codec: v.codec,
  status: v.status, rejectReason: v.reject_reason, createdAt: v.created_at,
  thumbUrl: v.thumb_key ? await ctx.storage.thumbUrl(v.thumb_key) : null,
})

const checkDates = (from: string | null | undefined, until: string | null | undefined) => {
  if (from && until && until < from) throw new ApiError(400, 'bad_dates')
}
const details = { title: text(120), advertiserName: z.string().trim().max(120), runFrom: day.nullable(), runUntil: day.nullable() }
const uploadBody = z.object({ ...details, fileName: text(300), sizeBytes: z.number().int().min(0) })
const MAX_REPORT_ROWS = 1000

export async function videoRoutes(app: FastifyInstance, ctx: Context) {
  const { db, storage, cfg } = ctx

  app.get('/api/videos', async (req) =>
    asAgent(ctx, req, async (sql) => {
      const { rows } = await sql.query(
        `SELECT ${VIDEO_COLUMNS('$1')},
           (SELECT coalesce(json_agg(json_build_object('id', s.id, 'name', s.name, 'areaName', a.name) ORDER BY a.name, s.name), '[]')
            FROM screen_videos sv JOIN screens s ON s.id = sv.screen_id JOIN areas a ON a.id = s.area_id WHERE sv.video_id = v.id) AS screens
         FROM videos v WHERE v.deleted_at IS NULL ORDER BY v.created_at DESC`, [cfg.TIME_ZONE])
      const { rows: used } = await sql.query(
        `SELECT ${STORAGE_USED} AS used, storage_limit_bytes AS "limit" FROM agents WHERE id = current_agent_id()`)
      return {
        videos: await Promise.all(rows.map(async (v) => ({ ...(await videoView(ctx, v)), screens: v.screens }))),
        storage: { usedBytes: used[0].used, limitBytes: used[0].limit },
        limits: { maxBytes: limits.video.maxBytes, extensions: limits.video.extensions, partBytes: limits.uploadPartBytes },
      }
    }))

  // Creates the video and gives out one link per part. The browser sends the parts straight to storage.
  app.post('/api/videos/upload', async (req, reply) => {
    const { id: agentId } = await requireSession(ctx, req, 'agent')
    const body = uploadBody.parse(req.body)
    checkDates(body.runFrom, body.runUntil)
    const extension = body.fileName.split('.').pop()!.toLowerCase()
    if (!(limits.video.extensions as readonly string[]).includes(extension)) throw new ApiError(400, 'type_not_allowed')
    if (body.sizeBytes < 1) throw new ApiError(400, 'file_empty')
    if (body.sizeBytes > limits.video.maxBytes) throw new ApiError(400, 'file_too_big')
    await rateLimit(ctx, `upload:${agentId}`, limits.rates.uploadsPerAgent)

    const id = randomUUID()
    const key = videoKey(agentId, id)
    const uploadId = await storage.startUpload(key)
    try {
      await db.forAgent(agentId, async (sql) => {
        // The lock makes two uploads at once see each other's size.
        await sql.query('SELECT 1 FROM agents WHERE id = current_agent_id() FOR NO KEY UPDATE')
        const { rows } = await sql.query(
          `SELECT ${STORAGE_USED} + $1::bigint > storage_limit_bytes AS full FROM agents WHERE id = current_agent_id()`, [body.sizeBytes])
        if (rows[0].full) throw new ApiError(409, 'storage_full')
        await sql.query(
          `INSERT INTO videos (id, agent_id, title, advertiser_name, run_from, run_until, storage_key, size_bytes, upload_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [id, agentId, body.title, body.advertiserName, body.runFrom, body.runUntil, key, body.sizeBytes, uploadId])
      })
    } catch (err) {
      await storage.abortUpload(key, uploadId).catch(() => {}) // the bucket drops unfinished uploads by itself in the end
      throw err
    }
    const parts = await Promise.all(partsOf(body.sizeBytes).map(async (p) => ({ ...p, url: await storage.partUrl(key, uploadId, p) })))
    return reply.code(201).send({ id, partBytes: limits.uploadPartBytes, parts })
  })

  // A fresh link for a part, when the first one ran out on a slow connection.
  app.post('/api/videos/:id/part-url', async (req) => {
    const { id } = idParam.parse(req.params)
    const { number } = z.object({ number: z.number().int().min(1) }).parse(req.body)
    return asAgent(ctx, req, async (sql) => {
      const { rows } = await sql.query(
        "SELECT storage_key, upload_id, size_bytes FROM videos WHERE id = $1 AND status = 'uploading' AND deleted_at IS NULL", [id])
      const part = rows[0] && partsOf(rows[0].size_bytes)[number - 1]
      if (!part) throw notFound()
      return { url: await storage.partUrl(rows[0].storage_key, rows[0].upload_id, part) }
    })
  })

  // Joins the parts, then checks the video in the background. Safe to call again after a lost answer.
  app.post('/api/videos/:id/complete', async (req) => {
    const { id } = idParam.parse(req.params)
    const { id: agentId } = await requireSession(ctx, req, 'agent')
    const video = await db.forAgent(agentId, async (sql) =>
      (await sql.query('SELECT * FROM videos WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0])
    if (!video) throw notFound()
    if (video.status !== 'uploading') return { status: video.status }

    const result = await storage.finishUpload(video.storage_key, video.upload_id, video.size_bytes)
    if (result === 'missing_parts') throw new ApiError(409, 'upload_incomplete')
    if (result === 'gone' && (await storage.size(video.storage_key)) !== video.size_bytes) throw new ApiError(409, 'upload_lost')
    const { rowCount } = await db.forAgent(agentId, (sql) =>
      sql.query(
        `UPDATE videos SET status = 'checking', upload_id = NULL, uploaded_at = now()
         WHERE id = $1 AND deleted_at IS NULL AND status = 'uploading'`, [id]))
    if (!rowCount) {
      const { rows } = await db.forAgent(agentId, (sql) => sql.query('SELECT status, deleted_at FROM videos WHERE id = $1', [id]))
      if (!rows[0].deleted_at) return { status: rows[0].status } // two calls at once: the other one did it
      await storage.delete([video.storage_key]) // deleted in another tab just as it finished
      throw notFound()
    }
    ctx.checker.add(id)
    return { status: 'checking' }
  })

  app.patch('/api/videos/:id', async (req) => {
    const { id } = idParam.parse(req.params)
    const body = z.object(details).partial().parse(req.body)
    return asAgent(ctx, req, async (sql) => {
      const { rows } = await sql.query('SELECT * FROM videos WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])
      const old = rows[0]
      if (!old) throw notFound()
      const from = body.runFrom === undefined ? old.run_from : body.runFrom
      const until = body.runUntil === undefined ? old.run_until : body.runUntil
      checkDates(from, until)
      await sql.query(
        'UPDATE videos SET title = $2, advertiser_name = $3, run_from = $4, run_until = $5 WHERE id = $1',
        [id, body.title ?? old.title, body.advertiserName ?? old.advertiser_name, from, until])
      if (from !== old.run_from || until !== old.run_until) await bumpScreens(sql, await screensUsing(sql, id))
      return { ok: true }
    })
  })

  // The other way round from a screen's playlist: tick the screens this video plays on.
  // It goes to the end of lists it is new in; the rest of every list stays as it was.
  app.put('/api/videos/:id/screens', { bodyLimit: 256 * 1024 }, async (req) => {
    const { id } = idParam.parse(req.params)
    const screenIds = [...new Set(z.object({ screenIds: z.array(z.uuid().toLowerCase()).max(limits.maxScreens) }).parse(req.body).screenIds)]
    return asAgent(ctx, req, async (sql, agentId) => {
      const { rowCount } = await sql.query("SELECT 1 FROM videos WHERE id = $1 AND deleted_at IS NULL AND status = 'ready' FOR SHARE", [id])
      if (!rowCount) throw notFound()
      const { rows: screens } = await sql.query(
        `SELECT id, id = ANY($1::uuid[]) AS wanted FROM screens
         WHERE deleted_at IS NULL AND (id = ANY($1::uuid[]) OR id IN (SELECT screen_id FROM screen_videos WHERE video_id = $2))
         ORDER BY id FOR UPDATE`, [screenIds, id])
      if (screens.filter((s) => s.wanted).length !== screenIds.length) throw notFound()
      const now = new Set(await screensUsing(sql, id))
      const added = screenIds.filter((s) => !now.has(s))
      const removed = screens.filter((s) => !s.wanted && now.has(s.id)).map((s) => s.id as string)
      const { rowCount: full } = await sql.query(
        'SELECT 1 FROM screen_videos WHERE screen_id = ANY($1::uuid[]) GROUP BY screen_id HAVING count(*) >= $2 LIMIT 1',
        [added, limits.maxPlaylistItems])
      if (full) throw new ApiError(409, 'playlist_full')
      await sql.query('DELETE FROM screen_videos WHERE video_id = $1 AND screen_id = ANY($2::uuid[])', [id, removed])
      await sql.query(
        `INSERT INTO screen_videos (agent_id, screen_id, video_id, position)
         SELECT $1, s, $2, (SELECT coalesce(max(position), 0) + 1 FROM screen_videos WHERE screen_id = s) FROM unnest($3::uuid[]) s`,
        [agentId, id, added])
      await bumpScreens(sql, [...added, ...removed])
      return { screens: screenIds.length }
    })
  })

  // Also cancels an upload that is still running.
  app.delete('/api/videos/:id', async (req) => {
    const { id } = idParam.parse(req.params)
    await asAgent(ctx, req, async (sql) => {
      const { rowCount } = await sql.query('SELECT 1 FROM videos WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])
      if (!rowCount) throw notFound()
      const screens = await screensUsing(sql, id)
      await bumpScreens(sql, screens)
      await sql.query('DELETE FROM screen_videos WHERE video_id = $1', [id])
      await sql.query('UPDATE videos SET deleted_at = now() WHERE id = $1', [id])
    })
    // The cleanup job tries again if storage does not answer now.
    await deleteFiles(db, storage, id).catch((err) => req.log.error({ err: (err as Error).message }, 'could not delete files, will retry'))
    return { ok: true }
  })

  // For the agent to watch their own video.
  app.get('/api/videos/:id/link', async (req) => {
    const { id } = idParam.parse(req.params)
    return asAgent(ctx, req, async (sql) => {
      const { rows } = await sql.query(
        "SELECT storage_key FROM videos WHERE id = $1 AND deleted_at IS NULL AND status IN ('ready', 'disabled')", [id])
      if (!rows[0]) throw notFound()
      return { url: await storage.downloadUrl(rows[0].storage_key, 'video/mp4') }
    })
  })

  // Proof of play: how often each video ran on each screen. Deleted videos and screens stay listed.
  app.get('/api/plays', async (req) => {
    const { from, to } = z.object({ from: day, to: day }).parse(req.query)
    checkDates(from, to)
    return asAgent(ctx, req, async (sql) => {
      const { rows } = await sql.query(
        `SELECT p.video_id, p.screen_id, v.title, v.advertiser_name, s.name AS screen_name, a.name AS area_name,
           count(*)::int AS plays, sum(p.duration_sec) AS seconds, min(p.started_at) AS first_at, max(p.started_at) AS last_at,
           sum(count(*)) OVER ()::int AS total
         FROM plays p JOIN videos v ON v.id = p.video_id JOIN screens s ON s.id = p.screen_id JOIN areas a ON a.id = s.area_id
         WHERE p.started_at >= $1::date::timestamp AT TIME ZONE $3 AND p.started_at < ($2::date + 1)::timestamp AT TIME ZONE $3
         GROUP BY p.video_id, p.screen_id, v.title, v.advertiser_name, s.name, a.name
         ORDER BY lower(v.advertiser_name), lower(v.title), v.title, a.name, s.name LIMIT ${MAX_REPORT_ROWS + 1}`,
        [from, to, cfg.TIME_ZONE])
      return {
        total: rows[0]?.total ?? 0,
        more: rows.length > MAX_REPORT_ROWS,
        rows: rows.slice(0, MAX_REPORT_ROWS).map((r) => ({
          videoId: r.video_id, title: r.title, advertiserName: r.advertiser_name, screenId: r.screen_id, screenName: r.screen_name,
          areaName: r.area_name, plays: r.plays, seconds: Math.round(r.seconds), firstAt: r.first_at, lastAt: r.last_at,
        })),
      }
    })
  })
}
