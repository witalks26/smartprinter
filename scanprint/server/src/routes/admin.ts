import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  checkPassword, createResetLink, endSession, rateLimit, requireSession, sha256, startSession, visitorKey,
} from '../auth.js'
import type { Context } from '../context.js'
import { ApiError, notFound } from '../errors.js'
import { limits } from '../limits.js'
import { publish } from '../live.js'

/** Shop figures only. The platform admin has no route to customer names or files. */
const SHOPS = `
  SELECT s.*,
    (SELECT count(*)::int FROM orders o WHERE o.shop_id = s.id AND o.submitted_at > now() - interval '7 days') AS week_orders,
    (SELECT count(*)::int FROM orders o WHERE o.shop_id = s.id AND o.submitted_at IS NOT NULL) AS all_orders,
    (SELECT coalesce(sum(size_bytes), 0)::bigint FROM order_files f
      WHERE f.shop_id = s.id AND f.uploaded_at IS NOT NULL AND f.scan_status <> 'failed') AS storage_bytes
  FROM shops s`
const shopView = (s: Record<string, any>) => ({
  id: s.id, name: s.name, city: s.city, slug: s.slug, createdAt: s.created_at, lastActiveAt: s.last_active_at,
  state: s.suspended_at ? 'suspended' : s.status === 'paused' ? 'paused' : 'open',
  weekOrders: s.week_orders, storageBytes: s.storage_bytes,
})
const shopParams = z.object({ id: z.uuid() })

export async function adminRoutes(app: FastifyInstance, ctx: Context) {
  const { db, cfg } = ctx

  app.post('/api/admin/login', async (req, reply) => {
    const body = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().min(1).max(200) }).parse(req.body)
    await rateLimit(ctx, `login:${visitorKey(cfg, req)}`, limits.rates.loginPerIp)
    await rateLimit(ctx, `login-admin:${sha256(body.email)}`, limits.rates.loginPerAccount)
    const { rows } = await db.system.query('SELECT id, password_hash FROM platform_admins WHERE email = $1', [body.email])
    if (!(await checkPassword(rows[0]?.password_hash, body.password))) throw new ApiError(401, 'bad_login')
    await startSession(ctx, reply, 'admin', rows[0].id)
    return { ok: true }
  })

  app.post('/api/admin/logout', async (req, reply) => {
    await requireSession(ctx, req, 'admin')
    await endSession(ctx, req, reply, 'admin')
    return { ok: true }
  })

  app.get('/api/admin/shops', async (req) => {
    const session = await requireSession(ctx, req, 'admin')
    const shops = (await db.system.query(`${SHOPS} ORDER BY s.created_at DESC`)).rows.map(shopView)
    const { rows } = await db.system.query(
      'SELECT count(*)::int AS n FROM orders WHERE submitted_at IS NOT NULL AND order_date = (now() AT TIME ZONE $1)::date', [cfg.TIME_ZONE])
    return {
      csrf: session.csrf,
      shops,
      totals: { shops: shops.length, ordersToday: rows[0].n, storageBytes: shops.reduce((sum, s) => sum + s.storageBytes, 0) },
    }
  })

  app.get('/api/admin/shops/:id', async (req) => {
    const session = await requireSession(ctx, req, 'admin')
    const { id } = shopParams.parse(req.params)
    const s = (await db.system.query(`${SHOPS} WHERE s.id = $1`, [id])).rows[0]
    if (!s) throw notFound()
    return {
      csrf: session.csrf,
      shop: {
        ...shopView(s), area: s.area, ownerName: s.owner_name, email: s.email, phone: s.phone,
        url: `${cfg.APP_ORIGIN}/s/${s.slug}`, retentionHours: s.retention_hours, allOrders: s.all_orders,
      },
    }
  })

  app.post('/api/admin/shops/:id/suspended', async (req) => {
    await requireSession(ctx, req, 'admin')
    const { id } = shopParams.parse(req.params)
    const { suspended } = z.object({ suspended: z.boolean() }).parse(req.body)
    await db.tx(async (sql) => {
      const { rowCount } = await sql.query(
        'UPDATE shops SET suspended_at = CASE WHEN $2 THEN coalesce(suspended_at, now()) END WHERE id = $1', [id, suspended])
      if (!rowCount) throw notFound()
      await publish(sql, { shopId: id, kind: 'shop' })
    })
    return { ok: true }
  })

  // For shops that signed up with a phone number, which cannot get a reset email.
  app.post('/api/admin/shops/:id/reset-link', async (req) => {
    await requireSession(ctx, req, 'admin')
    const { id } = shopParams.parse(req.params)
    if (!(await db.system.query('SELECT 1 FROM shops WHERE id = $1', [id])).rowCount) throw notFound()
    return { link: await db.tx((sql) => createResetLink(cfg, sql, id)) }
  })
}
