import type { FastifyBaseLogger } from 'fastify'
import type { Db, Sql } from './db.js'
import { type Extension, matchesType } from './fileTypes.js'
import { limits } from './limits.js'
import { publish } from './live.js'
import { countPages } from './pages.js'
import type { Scan } from './scanner.js'
import { checkedKey, incomingKey, type Storage } from './storage.js'

type FailReason = 'wrong_type' | 'virus' | 'damaged' | 'size'
const PARALLEL = 3

/** Brings the order's own totals in line with its files. They stay after the files are deleted. */
export const updateTotals = (sql: Sql, orderId: string) =>
  sql.query(
    `UPDATE orders SET file_count = f.n, total_pages = f.pages, pages_unknown = f.unknown
     FROM (SELECT count(*)::int AS n, coalesce(sum(page_count), 0)::int AS pages,
             coalesce(bool_or(page_count IS NULL), false) AS unknown
           FROM order_files WHERE order_id = $1 AND scan_status <> 'failed') f
     WHERE id = $1`,
    [orderId],
  )

/** Moves uploaded files from "checking" to "clean" or "failed". */
export class Checker {
  private waiting: string[] = []
  private running = new Set<Promise<void>>()
  private stopped = false
  constructor(
    private db: Db,
    private storage: Storage,
    private scan: Scan,
    private log: FastifyBaseLogger,
  ) {}

  add(fileId: string) {
    if (!this.waiting.includes(fileId)) this.waiting.push(fileId)
    this.next()
  }

  private next() {
    while (!this.stopped && this.running.size < PARALLEL && this.waiting.length) {
      const fileId = this.waiting.shift()!
      const job: Promise<void> = this.check(fileId)
        // Fail closed: no verdict means the file stays "checking" until retryStuck picks it up.
        .catch((err) => this.log.error({ fileId, err: (err as Error).message }, 'file check failed, will retry'))
        .finally(() => {
          this.running.delete(job)
          this.next()
        })
      this.running.add(job)
    }
  }

  /** Files whose check was cut short: scanner down, server restarted. */
  async retryStuck() {
    const { rows } = await this.db.system.query(
      `SELECT id FROM order_files WHERE scan_status = 'checking' AND uploaded_at IS NOT NULL
         AND coalesce(check_started_at, uploaded_at) < now() - interval '3 minutes' ORDER BY uploaded_at LIMIT 100`,
    )
    for (const r of rows) this.add(r.id)
  }

  private async check(fileId: string) {
    // Claiming the row stops two server instances from checking the same file.
    const { rows } = await this.db.system.query(
      `UPDATE order_files SET check_started_at = now()
       WHERE id = $1 AND scan_status = 'checking' AND uploaded_at IS NOT NULL
         AND (check_started_at IS NULL OR check_started_at < now() - interval '3 minutes')
       RETURNING shop_id, order_id, extension, mime_type, size_bytes`,
      [fileId],
    )
    const file = rows[0]
    if (!file) return
    const incoming = incomingKey(file.shop_id, file.order_id, fileId)
    const checked = checkedKey(file.shop_id, file.order_id, fileId)

    const bytes = await this.storage.read(incoming, limits.maxFileBytes)
    let fail: FailReason | null = null
    let pages: number | null = null
    let scanned = false
    if (bytes === null || bytes === 'too_big' || bytes.length !== file.size_bytes) {
      fail = 'size'
    } else if (!matchesType(bytes, file.extension as Extension)) {
      fail = 'wrong_type'
    } else {
      const verdict = await this.scan(bytes)
      scanned = verdict !== 'not_scanned'
      const counted = verdict === 'infected' ? null : await countPages(bytes, file.extension)
      if (verdict === 'infected') fail = 'virus'
      else if (counted === 'damaged') fail = 'damaged'
      else pages = counted
    }

    if (!fail) await this.storage.put(checked, bytes as Buffer, file.mime_type)
    // Deleted before the result is saved, so a "failed" file is certain to be gone.
    await this.storage.delete([incoming])

    const saved = await this.db.forShop(file.shop_id, async (sql) => {
      const { rows: order } = await sql.query(
        'SELECT submitted_at FROM orders WHERE id = $1 AND files_deleted_at IS NULL FOR UPDATE', [file.order_id])
      if (!order[0]) return false
      const { rowCount } = await sql.query(
        `UPDATE order_files SET scan_status = $2, fail_reason = $3, page_count = $4, storage_key = $5, virus_scanned = $6
         WHERE id = $1 AND scan_status = 'checking'`,
        [fileId, fail ? 'failed' : 'clean', fail, pages, checked, scanned],
      )
      if (!rowCount) return false
      await updateTotals(sql, file.order_id)
      await publish(sql, { shopId: file.shop_id, orderId: file.order_id, kind: order[0].submitted_at ? 'order' : 'draft' })
      return true
    })
    // The customer removed the file, or it was auto-deleted, while it was being checked.
    if (!saved && !fail) await this.storage.delete([checked])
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
