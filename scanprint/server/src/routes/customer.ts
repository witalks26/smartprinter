import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { randomToken, rateLimit, visitorKey } from '../auth.js'
import { updateTotals } from '../checker.js'
import type { Context } from '../context.js'
import type { Sql } from '../db.js'
import { ApiError, notFound } from '../errors.js'
import { cleanName, extensionOf, FILE_TYPES } from '../fileTypes.js'
import { limits, PAPER_SIZES } from '../limits.js'
import { publish } from '../live.js'
import { orderNumber } from '../orderNumber.js'
import { checkedKey, incomingKey } from '../storage.js'

const fileInput = z.object({ name: z.string().min(1).max(500), size: z.number().int() })
const orderInput = z.object({
  customerName: z.string().trim().min(1).max(limits.maxNameLength),
  note: z.string().trim().max(limits.maxNoteLength).default(''),
  copies: z.number().int().min(1).max(limits.maxCopies),
  colour: z.enum(['bw', 'colour']),
  sides: z.enum(['single', 'double']),
  paperSize: z.enum(PAPER_SIZES),
  files: z.array(fileInput).min(1),
})
const tokenParams = z.object({ token: z.string().regex(/^[\w-]{43}$/) })
const fileParams = tokenParams.extend({ fileId: z.uuid() })

/** Adds file rows after checking every limit against what the order already holds. */
async function addFiles(sql: Sql, shopId: string, orderId: string, files: z.infer<typeof fileInput>[]) {
  const { rows } = await sql.query(
    `SELECT count(*) FILTER (WHERE scan_status <> 'failed')::int AS n, coalesce(max(position), 0) AS last,
       coalesce(sum(size_bytes) FILTER (WHERE scan_status <> 'failed'), 0)::bigint AS bytes
     FROM order_files WHERE order_id = $1`,
    [orderId],
  )
  const have = rows[0] as { n: number; last: number; bytes: number }
  if (have.n + files.length > limits.maxFilesPerOrder) throw new ApiError(400, 'too_many_files')
  if (files.some((f) => f.size > limits.maxFileBytes)) throw new ApiError(400, 'file_too_big')
  if (files.some((f) => f.size < 1)) throw new ApiError(400, 'file_empty')
  if (have.bytes + files.reduce((sum, f) => sum + f.size, 0) > limits.maxOrderBytes) {
    throw new ApiError(400, 'order_too_big')
  }
  const ids: string[] = []
  for (const [i, f] of files.entries()) {
    const ext = extensionOf(f.name)
    if (!ext) throw new ApiError(400, 'type_not_allowed')
    const id = randomUUID()
    await sql.query(
      `INSERT INTO order_files (id, shop_id, order_id, position, original_name, extension, storage_key, mime_type, size_bytes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, shopId, orderId, have.last + i + 1, cleanName(f.name, ext), ext, incomingKey(shopId, orderId, id), FILE_TYPES[ext].mime, f.size],
    )
    ids.push(id)
  }
  await updateTotals(sql, orderId)
  return ids
}

export async function customerRoutes(app: FastifyInstance, ctx: Context) {
  const { db, cfg, storage } = ctx

  const shopBySlug = async (params: unknown) => {
    const { slug } = z.object({ slug: z.string().max(60) }).parse(params)
    const { rows } = await db.system.query(
      `SELECT id, name, slug, status, suspended_at, paper_sizes_enabled FROM shops
       WHERE slug = $1 OR previous_slug = $1`,
      [slug.toLowerCase()],
    )
    if (!rows[0]) throw notFound()
    return rows[0]
  }

  /** The secret token in the link is what lets a customer in; the shop id comes from the order it names. */
  const orderByToken = async (params: unknown) => {
    const { token } = tokenParams.parse(params)
    const { rows } = await db.system.query(
      `SELECT o.id, o.shop_id, o.submitted_at, s.suspended_at,
         o.created_at < now() - make_interval(secs => $2) AS stale
       FROM orders o JOIN shops s ON s.id = o.shop_id WHERE o.status_token = $1`,
      [token, limits.draftUploadSeconds],
    )
    if (!rows[0]) throw notFound()
    return rows[0]
  }
  const draftByToken = async (params: unknown) => {
    const order = await orderByToken(params)
    if (order.submitted_at) throw new ApiError(409, 'already_sent')
    if (order.stale) throw new ApiError(410, 'draft_expired')
    if (order.suspended_at) throw new ApiError(403, 'shop_unavailable')
    return order
  }
  /** Locks the draft so adding, removing and sending cannot overlap. */
  const lockDraft = async (sql: Sql, id: string) => {
    const { rows } = await sql.query('SELECT submitted_at FROM orders WHERE id = $1 FOR UPDATE', [id])
    if (!rows[0]) throw notFound()
    if (rows[0].submitted_at) throw new ApiError(409, 'already_sent')
  }

  app.get('/api/public/shops/:slug', async (req) => {
    const shop = await shopBySlug(req.params)
    if (shop.suspended_at) return { state: 'suspended' }
    return {
      state: shop.status === 'paused' ? 'paused' : 'open',
      name: shop.name,
      slug: shop.slug,
      paperSizes: shop.paper_sizes_enabled,
      extensions: Object.keys(FILE_TYPES),
      limits: {
        maxFileBytes: limits.maxFileBytes, maxFiles: limits.maxFilesPerOrder, maxOrderBytes: limits.maxOrderBytes,
        maxCopies: limits.maxCopies, maxName: limits.maxNameLength, maxNote: limits.maxNoteLength,
      },
    }
  })

  app.post('/api/public/shops/:slug/orders', async (req, reply) => {
    const shop = await shopBySlug(req.params)
    if (shop.suspended_at) throw new ApiError(403, 'shop_unavailable')
    if (shop.status === 'paused') throw new ApiError(403, 'shop_paused')
    const body = orderInput.parse(req.body)
    if (!shop.paper_sizes_enabled.includes(body.paperSize)) throw new ApiError(400, 'paper_size_off')
    await rateLimit(ctx, `orders:${visitorKey(cfg, req)}`, limits.rates.ordersPerIp)
    await rateLimit(ctx, `orders-shop:${shop.id}`, limits.rates.ordersPerShop)
    const token = randomToken()
    const fileIds = await db.forShop(shop.id, async (sql) => {
      const { rows } = await sql.query(
        `INSERT INTO orders (shop_id, customer_name, note, copies, colour, sides, paper_size, status_token)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [shop.id, body.customerName, body.note || null, body.copies, body.colour, body.sides, body.paperSize, token],
      )
      return addFiles(sql, shop.id, rows[0].id, body.files)
    })
    return reply.code(201).send({ token, fileIds })
  })

  app.post('/api/public/orders/:token/files', async (req, reply) => {
    const order = await draftByToken(req.params)
    const file = fileInput.parse(req.body)
    const [fileId] = await db.forShop(order.shop_id, async (sql) => {
      await lockDraft(sql, order.id)
      // Stops one order from collecting endless failed files.
      const { rows } = await sql.query('SELECT count(*)::int AS n FROM order_files WHERE order_id = $1', [order.id])
      if (rows[0].n >= limits.maxFilesPerOrder * 3) throw new ApiError(400, 'too_many_files')
      return addFiles(sql, order.shop_id, order.id, [file])
    })
    return reply.code(201).send({ fileId })
  })

  app.delete('/api/public/orders/:token/files/:fileId', async (req) => {
    const order = await draftByToken(req.params)
    const { fileId } = fileParams.parse(req.params)
    await db.forShop(order.shop_id, async (sql) => {
      await lockDraft(sql, order.id)
      await sql.query('DELETE FROM order_files WHERE id = $1 AND order_id = $2', [fileId, order.id])
      await updateTotals(sql, order.id)
    })
    // If this fails, the draft or retention clean-up still removes it.
    await storage
      .delete([incomingKey(order.shop_id, order.id, fileId), checkedKey(order.shop_id, order.id, fileId)])
      .catch((err) => req.log.warn({ err: (err as Error).message }, 'could not delete a removed file yet'))
    return { ok: true }
  })

  // Asked for just before each upload (and each retry), so waiting in the queue never uses up its 10 minutes.
  app.post('/api/public/orders/:token/files/:fileId/url', async (req) => {
    const order = await draftByToken(req.params)
    const { fileId } = fileParams.parse(req.params)
    const { rows } = await db.forShop(order.shop_id, (sql) =>
      sql.query(
        `SELECT mime_type, size_bytes FROM order_files
         WHERE id = $1 AND order_id = $2 AND scan_status = 'checking' AND uploaded_at IS NULL`,
        [fileId, order.id],
      ))
    if (!rows[0]) throw notFound()
    const key = incomingKey(order.shop_id, order.id, fileId)
    return { url: await storage.uploadUrl(key, rows[0].mime_type, rows[0].size_bytes), contentType: rows[0].mime_type }
  })

  app.post('/api/public/orders/:token/files/:fileId/uploaded', async (req) => {
    const order = await draftByToken(req.params)
    const { fileId } = fileParams.parse(req.params)
    const { rowCount } = await db.forShop(order.shop_id, (sql) =>
      sql.query(
        'UPDATE order_files SET uploaded_at = now() WHERE id = $1 AND order_id = $2 AND uploaded_at IS NULL',
        [fileId, order.id],
      ))
    if (rowCount) ctx.checker.add(fileId)
    return { ok: true }
  })

  /** Gives the order its number and hands it to the shop. Safe to repeat after a lost reply. */
  app.post('/api/public/orders/:token/submit', async (req) => {
    const order = await orderByToken(req.params)
    if (!order.submitted_at) await draftByToken(req.params)
    return db.forShop(order.shop_id, async (sql) => {
      const { rows } = await sql.query('SELECT submitted_at, order_number FROM orders WHERE id = $1 FOR UPDATE', [order.id])
      if (!rows[0]) throw notFound()
      if (rows[0].submitted_at) return { orderNumber: rows[0].order_number }
      const { rows: files } = await sql.query(
        `SELECT count(*) FILTER (WHERE scan_status <> 'failed')::int AS usable,
           count(*) FILTER (WHERE scan_status = 'checking' AND uploaded_at IS NULL)::int AS missing
         FROM order_files WHERE order_id = $1`,
        [order.id],
      )
      if (files[0].missing) throw new ApiError(409, 'still_uploading')
      if (!files[0].usable) throw new ApiError(409, 'no_files')
      // The upsert locks the counter row, so two customers never get the same number.
      const { rows: counter } = await sql.query(
        `INSERT INTO daily_counters AS c (shop_id, date, last_number) VALUES ($1, (now() AT TIME ZONE $2)::date, 1)
         ON CONFLICT (shop_id, date) DO UPDATE SET last_number = c.last_number + 1 RETURNING date, last_number`,
        [order.shop_id, cfg.TIME_ZONE],
      )
      const number = orderNumber(counter[0].last_number)
      await sql.query(
        `UPDATE orders SET order_number = $2, order_date = $3, submitted_at = now(), updated_at = now() WHERE id = $1`,
        [order.id, number, counter[0].date],
      )
      await sql.query("INSERT INTO order_events (shop_id, order_id, to_status) VALUES ($1, $2, 'received')", [order.shop_id, order.id])
      await publish(sql, { shopId: order.shop_id, orderId: order.id, kind: 'order' })
      return { orderNumber: number }
    })
  })

  app.get('/api/public/orders/:token', async (req) => {
    const { id, shop_id } = await orderByToken(req.params)
    return db.forShop(shop_id, async (sql) => {
      const o = (await sql.query(
        'SELECT o.*, s.name AS shop_name, s.slug FROM orders o JOIN shops s ON s.id = o.shop_id WHERE o.id = $1', [id])).rows[0]
      if (!o) throw notFound()
      const files = await sql.query(
        `SELECT id, original_name, scan_status, fail_reason, uploaded_at IS NOT NULL AS uploaded
         FROM order_files WHERE order_id = $1 ORDER BY position`, [id])
      const events = await sql.query('SELECT to_status, at FROM order_events WHERE order_id = $1 ORDER BY id', [id])
      return {
        shopName: o.shop_name, slug: o.slug, submitted: o.submitted_at !== null, orderNumber: o.order_number,
        status: o.status, rejectReason: o.reject_reason, customerName: o.customer_name, copies: o.copies, colour: o.colour,
        sides: o.sides, paperSize: o.paper_size, fileCount: o.file_count, totalPages: o.total_pages,
        pagesUnknown: o.pages_unknown, filesDeleted: o.files_deleted_at !== null,
        files: files.rows.map((f) => ({
          id: f.id, name: f.original_name, status: f.scan_status, failReason: f.fail_reason, uploaded: f.uploaded,
        })),
        events: events.rows.map((e) => ({ status: e.to_status, at: e.at })),
      }
    })
  })

  app.get('/api/public/orders/:token/events', async (req, reply) => {
    const { id } = await orderByToken(req.params)
    ctx.live.open(`order:${id}`, 5, req, reply)
  })
}
