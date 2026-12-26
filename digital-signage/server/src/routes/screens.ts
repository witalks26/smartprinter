import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { asAgent } from '../auth.js'
import type { Context } from '../context.js'
import type { Sql } from '../db.js'
import { ApiError, notFound } from '../errors.js'
import { idParam, text } from '../fields.js'
import { limits } from '../limits.js'
import { withPairingCode } from '../pairing.js'
import { bumpScreens, setPlaylist } from '../playlists.js'
import { VIDEO_COLUMNS, videoView } from './videos.js'

export const SCREEN_STATUS = `CASE WHEN s.device_token_hash IS NULL THEN 'unpaired'
  WHEN s.last_seen_at > now() - interval '${limits.offlineAfterSeconds} seconds' THEN 'online' ELSE 'offline' END`

const SCREENS = `
  SELECT s.*, ${SCREEN_STATUS} AS status, a.name AS area_name, v.title AS now_playing,
    s.pairing_code_expires_at > now() AS code_valid,
    (SELECT count(*)::int FROM screen_videos sv WHERE sv.screen_id = s.id) AS video_count
  FROM screens s JOIN areas a ON a.id = s.area_id LEFT JOIN videos v ON v.id = s.now_playing_video_id
  WHERE s.deleted_at IS NULL`

const screenView = (s: Record<string, any>) => ({
  id: s.id, areaId: s.area_id, areaName: s.area_name, name: s.name, locationNote: s.location_note,
  orientation: s.orientation, muted: s.muted, status: s.status, videoCount: s.video_count,
  playlistVersion: s.playlist_version,
  pairingCode: s.code_valid ? s.pairing_code : null,
  pairingCodeExpiresAt: s.code_valid ? s.pairing_code_expires_at : null,
  pairedAt: s.paired_at, lastSeenAt: s.last_seen_at, lastSyncAt: s.last_sync_at, lastError: s.last_error,
  nowPlaying: s.status === 'online' ? s.now_playing : null,
  appVersion: s.app_version, freeStorageBytes: s.free_storage_bytes,
})

async function oneScreen(sql: Sql, id: string) {
  const { rows } = await sql.query(`${SCREENS} AND s.id = $1`, [id])
  if (!rows[0]) throw notFound()
  return screenView(rows[0])
}

/** Share locks let screens be added side by side, but not while the area is being deleted. */
async function useArea(sql: Sql, id: string) {
  const { rowCount } = await sql.query('SELECT 1 FROM areas WHERE id = $1 AND deleted_at IS NULL FOR SHARE', [id])
  if (!rowCount) throw notFound()
}

const NEW_CODE = `pairing_code_expires_at = now() + interval '${limits.pairingCodeSeconds} seconds'`
const areaBody = z.object({ name: text(80) })
const screenBody = z.object({
  areaId: z.uuid(),
  name: text(80),
  locationNote: z.string().trim().max(200).default(''),
  orientation: z.enum(['landscape', 'portrait']).default('landscape'),
})
const playlistBody = z.object({
  videoIds: z.array(z.uuid().toLowerCase()).max(limits.maxPlaylistItems)
    .refine((ids) => new Set(ids).size === ids.length),
})

export async function screenRoutes(app: FastifyInstance, ctx: Context) {
  // ---- Areas

  app.get('/api/areas', async (req) =>
    asAgent(ctx, req, async (sql) => {
      const { rows } = await sql.query(
        `SELECT a.id, a.name, (SELECT count(*)::int FROM screens s WHERE s.area_id = a.id AND s.deleted_at IS NULL) AS screens
         FROM areas a WHERE a.deleted_at IS NULL ORDER BY lower(a.name), a.created_at`)
      return { areas: rows.map((a) => ({ id: a.id, name: a.name, screenCount: a.screens })) }
    }))

  app.post('/api/areas', async (req, reply) => {
    const { name } = areaBody.parse(req.body)
    const area = await asAgent(ctx, req, async (sql, agentId) => {
      const { rows } = await sql.query(
        `INSERT INTO areas (agent_id, name) SELECT $1, $2
         WHERE (SELECT count(*) FROM areas WHERE deleted_at IS NULL) < $3 RETURNING id`, [agentId, name, limits.maxAreas])
      if (!rows[0]) throw new ApiError(409, 'too_many_areas')
      return { id: rows[0].id as string, name, screenCount: 0 }
    })
    return reply.code(201).send({ area })
  })

  app.patch('/api/areas/:id', async (req) => {
    const { id } = idParam.parse(req.params)
    const { name } = areaBody.parse(req.body)
    return asAgent(ctx, req, async (sql) => {
      const { rowCount } = await sql.query('UPDATE areas SET name = $2 WHERE id = $1 AND deleted_at IS NULL', [id, name])
      if (!rowCount) throw notFound()
      return { ok: true }
    })
  })

  app.delete('/api/areas/:id', async (req) => {
    const { id } = idParam.parse(req.params)
    return asAgent(ctx, req, async (sql) => {
      const { rowCount } = await sql.query('SELECT 1 FROM areas WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])
      if (!rowCount) throw notFound()
      const { rowCount: screens } = await sql.query('SELECT 1 FROM screens WHERE area_id = $1 AND deleted_at IS NULL LIMIT 1', [id])
      if (screens) throw new ApiError(409, 'area_has_screens')
      await sql.query('UPDATE areas SET deleted_at = now() WHERE id = $1', [id])
      return { ok: true }
    })
  })

  app.put('/api/areas/:id/playlist', async (req) => {
    const { id } = idParam.parse(req.params)
    const { videoIds } = playlistBody.parse(req.body)
    return asAgent(ctx, req, async (sql, agentId) => {
      await useArea(sql, id)
      const { rows } = await sql.query('SELECT id FROM screens WHERE area_id = $1 AND deleted_at IS NULL', [id])
      await setPlaylist(sql, agentId, rows.map((r) => r.id), videoIds)
      return { screens: rows.length }
    })
  })

  // ---- Screens

  app.get('/api/screens', async (req) =>
    asAgent(ctx, req, async (sql) => ({
      screens: (await sql.query(`${SCREENS} ORDER BY lower(a.name), a.id, lower(s.name), s.created_at`)).rows.map(screenView),
    })))

  app.post('/api/screens', async (req, reply) => {
    const body = screenBody.parse(req.body)
    const screen = await withPairingCode((code) =>
      asAgent(ctx, req, async (sql, agentId) => {
        await useArea(sql, body.areaId)
        const { rows } = await sql.query(
          `INSERT INTO screens (agent_id, area_id, name, location_note, orientation, muted, pairing_code, pairing_code_expires_at)
           SELECT $1, $2, $3, $4, $5, default_muted, $6, now() + make_interval(secs => $7) FROM agents
           WHERE id = current_agent_id() AND (SELECT count(*) FROM screens WHERE deleted_at IS NULL) < $8 RETURNING id`,
          [agentId, body.areaId, body.name, body.locationNote, body.orientation, code, limits.pairingCodeSeconds, limits.maxScreens])
        if (!rows[0]) throw new ApiError(409, 'too_many_screens')
        return oneScreen(sql, rows[0].id)
      }))
    return reply.code(201).send({ screen })
  })

  app.get('/api/screens/:id', async (req) => {
    const { id } = idParam.parse(req.params)
    return asAgent(ctx, req, async (sql) => ({ screen: await oneScreen(sql, id) }))
  })

  app.patch('/api/screens/:id', async (req) => {
    const { id } = idParam.parse(req.params)
    const body = z.object({
      areaId: z.uuid(), name: text(80), locationNote: z.string().trim().max(200),
      orientation: z.enum(['landscape', 'portrait']), muted: z.boolean(),
    }).partial().parse(req.body)
    return asAgent(ctx, req, async (sql) => {
      if (body.areaId) await useArea(sql, body.areaId)
      const { rowCount } = await sql.query(
        `UPDATE screens SET area_id = coalesce($2, area_id), name = coalesce($3, name), location_note = coalesce($4, location_note),
           orientation = coalesce($5, orientation), muted = coalesce($6, muted) WHERE id = $1 AND deleted_at IS NULL`,
        [id, body.areaId ?? null, body.name ?? null, body.locationNote ?? null, body.orientation ?? null, body.muted ?? null])
      if (!rowCount) throw notFound()
      // Players get these together with the playlist, so they must fetch it again.
      if (body.name !== undefined || body.orientation !== undefined || body.muted !== undefined) await bumpScreens(sql, [id])
      return { screen: await oneScreen(sql, id) }
    })
  })

  app.delete('/api/screens/:id', async (req) => {
    const { id } = idParam.parse(req.params)
    return asAgent(ctx, req, async (sql) => {
      const { rowCount } = await sql.query(
        `UPDATE screens SET deleted_at = now(), device_token_hash = NULL, pairing_code = NULL, pairing_code_expires_at = NULL
         WHERE id = $1 AND deleted_at IS NULL`, [id])
      if (!rowCount) throw notFound()
      await sql.query('DELETE FROM screen_videos WHERE screen_id = $1', [id])
      return { ok: true }
    })
  })

  app.post('/api/screens/:id/pairing-code', async (req) => {
    const { id } = idParam.parse(req.params)
    return withPairingCode((code) =>
      asAgent(ctx, req, async (sql) => {
        const { rowCount } = await sql.query(
          `UPDATE screens SET pairing_code = $2, ${NEW_CODE} WHERE id = $1 AND deleted_at IS NULL AND device_token_hash IS NULL`, [id, code])
        const screen = await oneScreen(sql, id)
        if (!rowCount) throw new ApiError(409, 'already_paired')
        return { screen }
      }))
  })

  // Clears the device token at once and shows a new code for the next box.
  app.post('/api/screens/:id/unpair', async (req) => {
    const { id } = idParam.parse(req.params)
    return withPairingCode((code) =>
      asAgent(ctx, req, async (sql) => {
        await sql.query(
          `UPDATE screens SET device_token_hash = NULL, paired_at = NULL, last_seen_at = NULL, last_sync_at = NULL, last_error = NULL,
             now_playing_video_id = NULL, app_version = NULL, free_storage_bytes = NULL, device_info = NULL,
             pairing_code = $2, ${NEW_CODE} WHERE id = $1 AND deleted_at IS NULL`, [id, code])
        return { screen: await oneScreen(sql, id) }
      }))
  })

  // ---- Playlist of one screen

  app.get('/api/screens/:id/playlist', async (req) => {
    const { id } = idParam.parse(req.params)
    return asAgent(ctx, req, async (sql) => {
      const screen = await oneScreen(sql, id)
      const { rows } = await sql.query(
        `SELECT ${VIDEO_COLUMNS('$2')} FROM screen_videos sv JOIN videos v ON v.id = sv.video_id
         WHERE sv.screen_id = $1 ORDER BY sv.position`, [id, ctx.cfg.TIME_ZONE])
      return { playlistVersion: screen.playlistVersion, videos: await Promise.all(rows.map((v) => videoView(ctx, v))) }
    })
  })

  app.put('/api/screens/:id/playlist', async (req) => {
    const { id } = idParam.parse(req.params)
    const { videoIds } = playlistBody.parse(req.body)
    return asAgent(ctx, req, async (sql, agentId) => {
      await oneScreen(sql, id)
      await setPlaylist(sql, agentId, [id], videoIds)
      return { playlistVersion: (await oneScreen(sql, id)).playlistVersion }
    })
  })
}
