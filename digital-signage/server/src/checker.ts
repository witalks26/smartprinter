import { createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import type { FastifyBaseLogger } from 'fastify'
import type { Db } from './db.js'
import { limits } from './limits.js'
import { judge, type RejectReason, ToolFailed, type VideoFacts, type VideoTools } from './probe.js'
import { type Storage, thumbKey } from './storage.js'

const PARALLEL = 2 // the server is shared with other apps

/** Moves uploaded videos from "checking" to "ready" or "rejected". */
export class Checker {
  private waiting: string[] = []
  private running = new Set<Promise<void>>()
  private stopped = false
  constructor(
    private db: Db,
    private storage: Storage,
    private tools: VideoTools,
    private log: FastifyBaseLogger,
  ) {}

  add(videoId: string) {
    if (!this.waiting.includes(videoId)) this.waiting.push(videoId)
    this.next()
  }

  private next() {
    while (!this.stopped && this.running.size < PARALLEL && this.waiting.length) {
      const videoId = this.waiting.shift()!
      const job: Promise<void> = this.check(videoId)
        .catch((err) => this.log.error({ videoId, err: (err as Error).message }, 'video check failed, will retry'))
        .finally(() => {
          this.running.delete(job)
          this.next()
        })
      this.running.add(job)
    }
  }

  /** Videos whose check failed or was cut short: storage down, server restarted. */
  async retryStuck() {
    const { rows } = await this.db.system.query(
      `SELECT id FROM videos WHERE status = 'checking' AND deleted_at IS NULL
         AND (check_started_at IS NULL OR check_started_at < now() - make_interval(secs => $1))
       ORDER BY uploaded_at LIMIT 100`, [limits.checkTimeoutSeconds])
    for (const r of rows) this.add(r.id)
  }

  private async check(videoId: string) {
    // Claiming the row stops two server instances from checking the same video.
    const { rows } = await this.db.system.query(
      `UPDATE videos SET check_started_at = now()
       WHERE id = $1 AND status = 'checking' AND deleted_at IS NULL
         AND (check_started_at IS NULL OR check_started_at < now() - make_interval(secs => $2))
       RETURNING id, agent_id, storage_key, size_bytes, check_attempts`,
      [videoId, limits.checkTimeoutSeconds],
    )
    const video = rows[0]
    if (!video) return
    try {
      await this.inspect(video)
    } catch (err) {
      // Only failures caused by the file itself count. An outage never rejects a good video.
      const fromFile = err instanceof ToolFailed
      if (fromFile && video.check_attempts + 1 >= limits.maxCheckAttempts) return this.reject(video, 'damaged')
      await this.db.system.query(
        'UPDATE videos SET check_started_at = NULL, check_attempts = check_attempts + $2 WHERE id = $1',
        [videoId, fromFile ? 1 : 0])
      throw err
    }
  }

  private async inspect(video: { id: string; agent_id: string; storage_key: string; size_bytes: number }) {
    const url = await this.storage.downloadUrl(video.storage_key, 'video/mp4', limits.checkTimeoutSeconds)
    const probe = await this.tools.probe(url)
    const { facts, reason } = judge(probe ?? {})
    if (reason) return this.reject(video, reason, facts)

    const hash = createHash('sha256')
    let size = 0
    await pipeline(
      await this.storage.stream(video.storage_key),
      async (chunks: AsyncIterable<Buffer>) => {
        for await (const chunk of chunks) {
          size += chunk.length
          hash.update(chunk)
        }
      },
      { signal: AbortSignal.timeout(limits.checkTimeoutSeconds * 1000 * 0.8) },
    )
    if (size !== video.size_bytes) return this.reject(video, 'damaged', facts)

    const thumb = thumbKey(video.agent_id, video.id)
    await this.storage.put(thumb, await this.tools.thumbnail(url), 'image/jpeg')
    const { rowCount } = await this.db.system.query(
      `UPDATE videos SET status = 'ready', sha256 = $2, thumb_key = $3, codec = $4, width = $5, height = $6, duration_sec = $7
       WHERE id = $1 AND status = 'checking' AND deleted_at IS NULL`,
      [video.id, hash.digest('hex'), thumb, facts.codec, facts.width, facts.height, facts.durationSec],
    )
    // The agent deleted the video while it was being checked.
    if (!rowCount) await this.storage.delete([thumb, video.storage_key])
  }

  private async reject(video: { id: string; storage_key: string }, reason: RejectReason, facts?: VideoFacts) {
    // Deleted before the result is saved, so a rejected file is certain to be gone.
    await this.storage.delete([video.storage_key])
    await this.db.system.query(
      `UPDATE videos SET status = 'rejected', reject_reason = $2, codec = $3, width = $4, height = $5, duration_sec = $6,
         files_deleted_at = now()
       WHERE id = $1 AND status = 'checking'`,
      [video.id, reason, facts?.codec, facts?.width, facts?.height, facts?.durationSec],
    )
  }

  /** Lets running checks finish on shutdown and in tests. */
  async idle() {
    while (this.running.size) await Promise.all(this.running)
  }

  async stop() {
    this.stopped = true
    await this.idle()
  }
}
