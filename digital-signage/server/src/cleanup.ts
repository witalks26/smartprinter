import type { FastifyBaseLogger } from 'fastify'
import type { Db } from './db.js'
import { limits } from './limits.js'
import type { Storage } from './storage.js'

type Log = Pick<FastifyBaseLogger, 'info' | 'error'>

/** Removes the stored files of one deleted video. Safe to repeat. */
export async function deleteFiles(db: Db, storage: Storage, videoId: string) {
  const { rows } = await db.system.query(
    'SELECT storage_key, thumb_key, upload_id FROM videos WHERE id = $1 AND deleted_at IS NOT NULL AND files_deleted_at IS NULL', [videoId])
  const video = rows[0]
  if (!video) return
  if (video.upload_id) await storage.abortUpload(video.storage_key, video.upload_id)
  await storage.delete([video.storage_key, ...(video.thumb_key ? [video.thumb_key] : [])])
  // Marked only after storage confirms, so a failure is simply retried next run.
  await db.system.query('UPDATE videos SET files_deleted_at = now(), upload_id = NULL WHERE id = $1', [videoId])
}

export async function runCleanup(db: Db, storage: Storage, log: Log) {
  await db.system.query(
    `UPDATE videos SET deleted_at = now() WHERE status = 'uploading' AND deleted_at IS NULL
       AND created_at < now() - make_interval(secs => $1)`, [limits.abandonedUploadSeconds])
  const { rows } = await db.system.query(
    'SELECT id FROM videos WHERE deleted_at IS NOT NULL AND files_deleted_at IS NULL ORDER BY deleted_at LIMIT 200')
  let removed = 0
  for (const { id } of rows) {
    try {
      await deleteFiles(db, storage, id)
      removed++
    } catch (err) {
      log.error({ videoId: id, err: (err as Error).message }, 'could not delete files, will retry')
    }
  }
  await db.system.query('DELETE FROM sessions WHERE expires_at < now()')
  await db.system.query('DELETE FROM password_resets WHERE expires_at < now()')
  await db.system.query('DELETE FROM rate_limits WHERE window_end < now()')
  if (removed) log.info({ removed }, 'deleted video files removed')
}
