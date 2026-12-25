import type { FastifyBaseLogger } from 'fastify'
import pg from 'pg'
import type { Db } from './db.js'
import { limits } from './limits.js'
import { publish } from './live.js'
import { orderPrefix, type Storage } from './storage.js'

type Log = Pick<FastifyBaseLogger, 'info' | 'error'>

/**
 * Deletes files whose time is up, then abandoned uploads and expired bookkeeping.
 * The database is updated only after storage confirms, so a failure is simply retried next run.
 */
export async function runCleanup(db: Db, storage: Storage, log: Log) {
  // One run at a time across all server instances. A session lock needs its own connection.
  const lock = new pg.Client({ connectionString: db.url })
  await lock.connect()
  try {
    const { rows } = await lock.query('SELECT pg_try_advisory_lock(727003) AS got')
    if (!rows[0].got) return { orders: 0, drafts: 0, failed: 0 }
    return await clean(db, storage, log)
  } finally {
    await lock.end()
  }
}

async function clean(db: Db, storage: Storage, log: Log) {
  let failed = 0
  const each = async (rows: { id: string; shop_id: string }[], fn: (r: { id: string; shop_id: string }) => Promise<unknown>) => {
    let done = 0
    for (const row of rows) {
      try {
        await storage.deletePrefix(orderPrefix(row.shop_id, row.id))
        await fn(row)
        done++
      } catch (err) {
        failed++
        log.error({ orderId: row.id, err: (err as Error).message }, 'could not delete files, will retry')
      }
    }
    return done
  }

  const due = await db.system.query(
    `SELECT o.id, o.shop_id FROM orders o JOIN shops s ON s.id = o.shop_id
     WHERE o.submitted_at IS NOT NULL AND o.files_deleted_at IS NULL AND (
       (o.finished_at IS NOT NULL AND o.finished_at <= now() - make_interval(hours => s.retention_hours))
       OR (o.finished_at IS NULL AND o.updated_at <= now() - make_interval(secs => $1)))
     ORDER BY o.updated_at`,
    [limits.untouchedDeleteSeconds],
  )
  const orders = await each(due.rows, ({ id, shop_id }) =>
    db.forShop(shop_id, async (sql) => {
      // The note may be personal too, so only the order's name, options, counts and times stay.
      await sql.query('UPDATE orders SET files_deleted_at = now(), note = NULL WHERE id = $1', [id])
      await sql.query('DELETE FROM order_files WHERE order_id = $1', [id])
      await publish(sql, { shopId: shop_id, orderId: id, kind: 'order' })
    }))

  const abandoned = await db.system.query(
    'SELECT id, shop_id FROM orders WHERE submitted_at IS NULL AND created_at <= now() - make_interval(secs => $1)',
    [limits.draftDeleteSeconds],
  )
  const drafts = await each(abandoned.rows, ({ id }) =>
    db.system.query('DELETE FROM orders WHERE id = $1 AND submitted_at IS NULL', [id]))

  await db.system.query('DELETE FROM sessions WHERE expires_at < now()')
  await db.system.query('DELETE FROM password_resets WHERE expires_at < now()')
  await db.system.query('DELETE FROM rate_limits WHERE window_end < now()')
  if (orders || drafts || failed) log.info({ orders, drafts, failed }, 'clean-up finished')
  return { orders, drafts, failed }
}
