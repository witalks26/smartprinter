import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { checkPassword, createResetLink, endSession, rateLimit, requireSession, sha256, startSession, visitorKey } from '../auth.js'
import type { Context } from '../context.js'
import { ApiError, notFound } from '../errors.js'
import { idParam } from '../fields.js'
import { limits } from '../limits.js'
import { bumpScreens, screensUsing } from '../playlists.js'
import { SCREEN_STATUS } from './screens.js'
import { STORAGE_USED } from './videos.js'

const AGENTS = `
  SELECT agents.*, ${STORAGE_USED} AS storage_bytes,
    (SELECT count(*)::int FROM screens s WHERE s.agent_id = agents.id AND s.deleted_at IS NULL) AS screens,
    (SELECT count(*)::int FROM screens s WHERE s.agent_id = agents.id AND s.deleted_at IS NULL AND ${SCREEN_STATUS} = 'online') AS online
  FROM agents`
const agentView = (a: Record<string, any>) => ({
  id: a.id, businessName: a.business_name, city: a.city, status: a.status, screens: a.screens, screensOnline: a.online,
  storageBytes: a.storage_bytes, storageLimitBytes: a.storage_limit_bytes, createdAt: a.created_at, lastActiveAt: a.last_active_at,
})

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

  app.get('/api/admin/agents', async (req) => {
    const session = await requireSession(ctx, req, 'admin')
    return { csrf: session.csrf, agents: (await db.system.query(`${AGENTS} ORDER BY created_at DESC`)).rows.map(agentView) }
  })

  app.get('/api/admin/totals', async (req) => {
    await requireSession(ctx, req, 'admin')
    const { rows } = await db.system.query(
      `SELECT count(*)::int AS agents, coalesce(sum(screens), 0)::int AS screens, coalesce(sum(online), 0)::int AS online,
         coalesce(sum(storage_bytes), 0)::bigint AS storage FROM (${AGENTS}) x`)
    const t = rows[0]
    return { agents: t.agents, screens: t.screens, screensOnline: t.online, storageBytes: t.storage }
  })

  app.get('/api/admin/agents/:id', async (req) => {
    const session = await requireSession(ctx, req, 'admin')
    const { id } = idParam.parse(req.params)
    const a = (await db.system.query(`${AGENTS} WHERE id = $1`, [id])).rows[0]
    if (!a) throw notFound()
    const { rows: videos } = await db.system.query(
      `SELECT id, title, advertiser_name, status, created_at FROM videos
       WHERE agent_id = $1 AND deleted_at IS NULL AND status IN ('ready', 'disabled') ORDER BY created_at DESC`, [id])
    return {
      csrf: session.csrf,
      agent: { ...agentView(a), ownerName: a.owner_name, email: a.email, phone: a.phone },
      videos: videos.map((v) => ({ id: v.id, title: v.title, advertiserName: v.advertiser_name, status: v.status, createdAt: v.created_at })),
    }
  })

  for (const [action, status] of [['suspend', 'suspended'], ['restore', 'active']] as const) {
    app.post(`/api/admin/agents/:id/${action}`, async (req) => {
      await requireSession(ctx, req, 'admin')
      const { id } = idParam.parse(req.params)
      await db.tx(async (sql) => {
        const { rowCount } = await sql.query('UPDATE agents SET status = $2 WHERE id = $1', [id, status])
        if (!rowCount) throw notFound()
        if (status === 'suspended') await sql.query('DELETE FROM sessions WHERE agent_id = $1', [id])
        // Every screen's list becomes empty, or comes back, at its next sync.
        await bumpScreens(sql, (await sql.query('SELECT id FROM screens WHERE agent_id = $1', [id])).rows.map((r) => r.id))
      })
      return { ok: true }
    })
  }

  app.post('/api/admin/agents/:id/storage-limit', async (req) => {
    await requireSession(ctx, req, 'admin')
    const { id } = idParam.parse(req.params)
    const { gigabytes } = z.object({ gigabytes: z.number().int().min(1).max(10_000) }).parse(req.body)
    const { rowCount } = await db.system.query('UPDATE agents SET storage_limit_bytes = $2 WHERE id = $1', [id, gigabytes * 1024 ** 3])
    if (!rowCount) throw notFound()
    return { ok: true }
  })

  // For agents who signed up with a phone number, which cannot get a reset email.
  app.post('/api/admin/agents/:id/reset-link', async (req) => {
    await requireSession(ctx, req, 'admin')
    const { id } = idParam.parse(req.params)
    if (!(await db.system.query('SELECT 1 FROM agents WHERE id = $1', [id])).rowCount) throw notFound()
    return { link: await db.tx((sql) => createResetLink(cfg, sql, id)) }
  })

  for (const [action, from, to] of [['disable', 'ready', 'disabled'], ['enable', 'disabled', 'ready']] as const) {
    app.post(`/api/admin/videos/:id/${action}`, async (req) => {
      await requireSession(ctx, req, 'admin')
      const { id } = idParam.parse(req.params)
      await db.tx(async (sql) => {
        const { rowCount } = await sql.query('UPDATE videos SET status = $3 WHERE id = $1 AND status = $2 AND deleted_at IS NULL', [id, from, to])
        if (!rowCount) throw notFound()
        await bumpScreens(sql, await screensUsing(sql, id))
      })
      return { ok: true }
    })
  }
}
