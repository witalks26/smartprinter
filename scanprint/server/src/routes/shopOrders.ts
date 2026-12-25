import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { requireSession } from '../auth.js'
import type { Context } from '../context.js'
import { ApiError, notFound } from '../errors.js'
import { type Extension, FILE_TYPES } from '../fileTypes.js'
import { ALLOWED_FROM, REJECT_REASONS, STATUSES } from '../limits.js'
import { publish } from '../live.js'

const PAGE = 50
const orderParams = z.object({ id: z.uuid() })

const orderView = (o: Record<string, any>) => ({
  id: o.id, orderNumber: o.order_number, orderDate: o.order_date, customerName: o.customer_name, note: o.note,
  copies: o.copies, colour: o.colour, sides: o.sides, paperSize: o.paper_size, status: o.status,
  rejectReason: o.reject_reason, fileCount: o.file_count, totalPages: o.total_pages, pagesUnknown: o.pages_unknown,
  filesDeleted: o.files_deleted_at !== null, submittedAt: o.submitted_at,
})

/**
 * Every query runs through db.forShop with the shop id from the session, and also names
 * current_shop_id(), so another shop's id simply finds nothing.
 */
export async function shopOrderRoutes(app: FastifyInstance, ctx: Context) {
  const { db, cfg } = ctx
  const signedIn = async (req: FastifyRequest) => {
    const session = await requireSession(ctx, req, 'shop')
    if (session.suspended) throw new ApiError(403, 'suspended')
    return session.id
  }

  app.get('/api/shop/orders', async (req) => {
    const shopId = await signedIn(req)
    const query = z
      .object({
        status: z.enum(STATUSES).default('received'),
        q: z.string().trim().max(60).default(''),
        offset: z.coerce.number().int().min(0).max(100_000).default(0),
      })
      .parse(req.query)
    return db.forShop(shopId, async (sql) => {
      const mine = 'shop_id = current_shop_id() AND submitted_at IS NOT NULL'
      // A search looks through every tab.
      const orders = query.q
        ? await sql.query(
            `SELECT * FROM orders WHERE ${mine} AND (order_number ILIKE $1 OR replace(order_number, '-', '') ILIKE $1 OR customer_name ILIKE $1)
             ORDER BY submitted_at DESC, id LIMIT ${PAGE + 1} OFFSET $2`,
            [`%${query.q.replace(/[\\%_]/g, '\\$&')}%`, query.offset])
        : await sql.query(
            `SELECT * FROM orders WHERE ${mine} AND status = $1 ORDER BY submitted_at DESC, id LIMIT ${PAGE + 1} OFFSET $2`,
            [query.status, query.offset])
      const counts = await sql.query(`SELECT status, count(*)::int AS n FROM orders WHERE ${mine} GROUP BY status`)
      const today = await sql.query(
        `SELECT count(*)::int AS orders,
           coalesce(sum(total_pages * copies) FILTER (WHERE status <> 'rejected'), 0)::int AS pages
         FROM orders WHERE ${mine} AND order_date = (now() AT TIME ZONE $1)::date`, [cfg.TIME_ZONE])
      const newest = await sql.query(
        `SELECT id, order_number, customer_name, submitted_at FROM orders WHERE ${mine} ORDER BY submitted_at DESC LIMIT 1`)
      return {
        orders: orders.rows.slice(0, PAGE).map(orderView),
        more: orders.rows.length > PAGE,
        counts: Object.fromEntries(STATUSES.map((s) => [s, counts.rows.find((r) => r.status === s)?.n ?? 0])),
        today: today.rows[0],
        newest: newest.rows[0]
          ? { id: newest.rows[0].id, orderNumber: newest.rows[0].order_number, customerName: newest.rows[0].customer_name, at: newest.rows[0].submitted_at }
          : null,
      }
    })
  })

  app.get('/api/shop/orders/:id', async (req) => {
    const shopId = await signedIn(req)
    const { id } = orderParams.parse(req.params)
    return db.forShop(shopId, async (sql) => {
      const order = (await sql.query(
        'SELECT * FROM orders WHERE id = $1 AND shop_id = current_shop_id() AND submitted_at IS NOT NULL', [id])).rows[0]
      if (!order) throw notFound()
      const files = await sql.query(
        `SELECT id, original_name, extension, size_bytes, page_count, scan_status, fail_reason, virus_scanned
         FROM order_files WHERE order_id = $1 AND shop_id = current_shop_id() ORDER BY position`, [id])
      const events = await sql.query(
        'SELECT to_status, at FROM order_events WHERE order_id = $1 AND shop_id = current_shop_id() ORDER BY id', [id])
      return {
        ...orderView(order),
        files: files.rows.map((f) => ({
          id: f.id, name: f.original_name, sizeBytes: f.size_bytes, pageCount: f.page_count, status: f.scan_status,
          failReason: f.fail_reason, virusScanned: f.virus_scanned, mimeType: FILE_TYPES[f.extension as Extension].mime, preview: FILE_TYPES[f.extension as Extension].preview,
        })),
        events: events.rows.map((e) => ({ status: e.to_status, at: e.at })),
      }
    })
  })

  app.post('/api/shop/orders/:id/status', async (req) => {
    const shopId = await signedIn(req)
    const { id } = orderParams.parse(req.params)
    const body = z
      .discriminatedUnion('to', [
        z.object({ to: z.enum(['approved', 'printing', 'done']) }),
        z.object({ to: z.literal('rejected'), reason: z.enum(REJECT_REASONS) }),
      ])
      .parse(req.body)
    return db.forShop(shopId, async (sql) => {
      const order = (await sql.query(
        'SELECT status FROM orders WHERE id = $1 AND shop_id = current_shop_id() AND submitted_at IS NOT NULL FOR UPDATE', [id])).rows[0]
      if (!order) throw notFound()
      if (order.status === body.to) return { ok: true } // the same button pressed on two devices
      if (!ALLOWED_FROM[body.to].includes(order.status)) throw new ApiError(409, 'status_changed')
      const finished = body.to === 'done' || body.to === 'rejected'
      await sql.query(
        `UPDATE orders SET status = $2, reject_reason = $3, updated_at = now(), finished_at = CASE WHEN $4 THEN now() END
         WHERE id = $1 AND shop_id = current_shop_id()`,
        [id, body.to, 'reason' in body ? body.reason : null, finished])
      await sql.query(
        'INSERT INTO order_events (shop_id, order_id, from_status, to_status) VALUES (current_shop_id(), $1, $2, $3)',
        [id, order.status, body.to])
      await publish(sql, { shopId, orderId: id, kind: 'order' })
      return { ok: true }
    })
  })

  // Only files that passed both checks get a link, and it lasts 5 minutes.
  app.get('/api/shop/orders/:id/files/:fileId/url', async (req) => {
    const shopId = await signedIn(req)
    const { id, fileId } = orderParams.extend({ fileId: z.uuid() }).parse(req.params)
    const { inline } = z.object({ inline: z.literal('1').optional() }).parse(req.query)
    const file = await db.forShop(shopId, async (sql) => (await sql.query(
      `SELECT f.storage_key, f.original_name, f.extension, f.mime_type FROM order_files f JOIN orders o ON o.id = f.order_id
       WHERE f.id = $1 AND f.order_id = $2 AND f.shop_id = current_shop_id()
         AND f.scan_status = 'clean' AND o.submitted_at IS NOT NULL`, [fileId, id])).rows[0])
    if (!file) throw notFound()
    return {
      url: await ctx.storage.downloadUrl(file.storage_key, {
        name: file.original_name, mimeType: file.mime_type,
        inline: Boolean(inline) && FILE_TYPES[file.extension as Extension].preview,
      }),
    }
  })

  app.get('/api/shop/events', async (req, reply) => {
    const shopId = await signedIn(req)
    ctx.live.open(`shop:${shopId}`, 20, req, reply)
  })
}
