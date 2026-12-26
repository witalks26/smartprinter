import type { Sql } from './db.js'
import { notFound } from './errors.js'

/**
 * Tells players to fetch their list again: they compare playlist_version on every sync.
 * Locks in id order, so two changes to the same screens wait for each other instead of deadlocking.
 */
export async function bumpScreens(sql: Sql, screenIds: string[]) {
  if (!screenIds.length) return
  await sql.query('SELECT 1 FROM screens WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [screenIds])
  await sql.query('UPDATE screens SET playlist_version = playlist_version + 1 WHERE id = ANY($1::uuid[])', [screenIds])
}

export async function screensUsing(sql: Sql, videoId: string): Promise<string[]> {
  const { rows } = await sql.query('SELECT screen_id FROM screen_videos WHERE video_id = $1', [videoId])
  return rows.map((r) => r.screen_id)
}

/** Replaces the ordered list on each screen. Screens that already have exactly this list are left alone. */
export async function setPlaylist(sql: Sql, agentId: string, screenIds: string[], videoIds: string[]) {
  // Videos before screens, the same order as deleting a video. A disabled video may stay in a
  // list the agent reorders; players never receive it.
  const { rows: videos } = await sql.query(
    `SELECT id FROM videos WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL AND status IN ('ready', 'disabled')
     ORDER BY id FOR SHARE`, [videoIds])
  if (videos.length !== videoIds.length) throw notFound()
  await sql.query('SELECT 1 FROM screens WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [screenIds])
  const { rows: changed } = await sql.query(
    `SELECT s.id FROM screens s WHERE s.id = ANY($1::uuid[])
       AND ARRAY(SELECT video_id FROM screen_videos WHERE screen_id = s.id ORDER BY position) <> $2::uuid[]`,
    [screenIds, videoIds])
  const ids = changed.map((r) => r.id as string)
  await sql.query('DELETE FROM screen_videos WHERE screen_id = ANY($1::uuid[])', [ids])
  await sql.query(
    `INSERT INTO screen_videos (agent_id, screen_id, video_id, position)
     SELECT $1, s, v.id, v.n FROM unnest($2::uuid[]) s, unnest($3::uuid[]) WITH ORDINALITY v(id, n)`,
    [agentId, ids, videoIds])
  await bumpScreens(sql, ids)
}
