import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  asAgent, checkPassword, createResetLink, endSession, hashPassword, rateLimit, requireSession, sha256, startSession, visitorKey,
} from '../auth.js'
import type { Context } from '../context.js'
import { ApiError } from '../errors.js'
import { parseContact, text } from '../fields.js'
import { limits, SYNC_INTERVALS } from '../limits.js'
import { bumpScreens } from '../playlists.js'
import { SCREEN_STATUS } from './screens.js'
import { STORAGE_USED } from './videos.js'

const password = z.string().min(8).max(200)
const signupBody = z.object({ businessName: text(80), city: text(80), ownerName: text(80), contact: text(200), password })

export async function accountRoutes(app: FastifyInstance, ctx: Context) {
  const { db, cfg } = ctx

  app.post('/api/auth/signup', async (req, reply) => {
    const body = signupBody.parse(req.body)
    const contact = parseContact(body.contact)
    await rateLimit(ctx, `signup:${visitorKey(cfg, req)}`, limits.rates.signupPerIp)
    const { rows } = await db.system.query(
      `INSERT INTO agents (business_name, city, owner_name, email, phone, password_hash, storage_limit_bytes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`,
      [body.businessName, body.city, body.ownerName, 'email' in contact ? contact.email : null,
        'phone' in contact ? contact.phone : null, await hashPassword(body.password), limits.storagePerAgentBytes],
    )
    if (!rows[0]) throw new ApiError(409, 'contact_taken')
    await startSession(ctx, reply, 'agent', rows[0].id)
    return reply.code(201).send({ ok: true })
  })

  app.post('/api/auth/login', async (req, reply) => {
    const body = z.object({ contact: text(200), password: z.string().min(1).max(200) }).parse(req.body)
    const contact = parseContact(body.contact)
    const value = 'email' in contact ? contact.email : contact.phone
    await rateLimit(ctx, `login:${visitorKey(cfg, req)}`, limits.rates.loginPerIp)
    await rateLimit(ctx, `login-account:${sha256(value)}`, limits.rates.loginPerAccount)
    const { rows } = await db.system.query('SELECT id, password_hash, status FROM agents WHERE email = $1 OR phone = $1', [value])
    if (!(await checkPassword(rows[0]?.password_hash, body.password))) throw new ApiError(401, 'bad_login')
    if (rows[0].status === 'suspended') throw new ApiError(403, 'suspended')
    await startSession(ctx, reply, 'agent', rows[0].id)
    return { ok: true }
  })

  app.post('/api/auth/logout', async (req, reply) => {
    await requireSession(ctx, req, 'agent')
    await endSession(ctx, req, reply, 'agent')
    return { ok: true }
  })

  // Always answers the same, so it does not reveal who has an account.
  app.post('/api/auth/forgot', async (req) => {
    const { contact: raw } = z.object({ contact: text(200) }).parse(req.body)
    const contact = parseContact(raw)
    await rateLimit(ctx, `forgot:${visitorKey(cfg, req)}`, limits.rates.forgotPerIp)
    if ('email' in contact) {
      await rateLimit(ctx, `forgot-account:${sha256(contact.email)}`, limits.rates.forgotPerAccount)
      const { rows } = await db.system.query('SELECT id FROM agents WHERE email = $1', [contact.email])
      if (rows[0]) {
        const link = await db.tx((sql) => createResetLink(cfg, sql, rows[0].id))
        // Not awaited: waiting for the mail server would show that the account exists.
        ctx.mailer
          .send(contact.email, 'Reset your password',
            `Open this link within 1 hour to choose a new password for your screens account:\n\n${link}\n\nIf you did not ask for this, ignore this email.`)
          .catch((err) => req.log.error({ err: (err as Error).message }, 'reset email failed'))
      }
    }
    return { emailEnabled: ctx.mailer.enabled }
  })

  app.post('/api/auth/reset', async (req) => {
    const body = z.object({ token: z.string().min(20).max(100), password }).parse(req.body)
    await rateLimit(ctx, `login:${visitorKey(cfg, req)}`, limits.rates.loginPerIp)
    const passwordHash = await hashPassword(body.password)
    await db.tx(async (sql) => {
      const { rows } = await sql.query(
        'DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING agent_id', [sha256(body.token)])
      if (!rows[0]) throw new ApiError(400, 'bad_reset')
      await sql.query('UPDATE agents SET password_hash = $1 WHERE id = $2', [passwordHash, rows[0].agent_id])
      await sql.query('DELETE FROM sessions WHERE agent_id = $1', [rows[0].agent_id])
    })
    return { ok: true }
  })

  app.get('/api/auth/me', async (req) => {
    const session = await requireSession(ctx, req, 'agent')
    const agent = await db.forAgent(session.id, async (sql) =>
      (await sql.query('SELECT * FROM agents WHERE id = current_agent_id()')).rows[0])
    return {
      csrf: session.csrf,
      agent: {
        businessName: agent.business_name, city: agent.city, ownerName: agent.owner_name, contact: agent.email ?? agent.phone,
        syncIntervalSec: agent.sync_interval_sec, defaultMuted: agent.default_muted,
      },
      options: { syncIntervals: SYNC_INTERVALS },
    }
  })

  app.patch('/api/settings', async (req) => {
    const body = z
      .object({
        businessName: text(80),
        syncIntervalSec: z.union(SYNC_INTERVALS.map((s) => z.literal(s))),
        defaultMuted: z.boolean(),
      })
      .partial()
      .parse(req.body)
    return asAgent(ctx, req, async (sql) => {
      const { rows: before } = await sql.query('SELECT sync_interval_sec FROM agents WHERE id = current_agent_id() FOR NO KEY UPDATE')
      await sql.query(
        `UPDATE agents SET business_name = coalesce($1, business_name), sync_interval_sec = coalesce($2, sync_interval_sec),
           default_muted = coalesce($3, default_muted) WHERE id = current_agent_id()`,
        [body.businessName ?? null, body.syncIntervalSec ?? null, body.defaultMuted ?? null])
      // Players learn their interval together with the playlist.
      if (body.syncIntervalSec && body.syncIntervalSec !== before[0].sync_interval_sec) {
        await bumpScreens(sql, (await sql.query('SELECT id FROM screens WHERE deleted_at IS NULL')).rows.map((r) => r.id))
      }
      return { ok: true }
    })
  })

  app.get('/api/dashboard', async (req) =>
    asAgent(ctx, req, async (sql) => {
      const { rows } = await sql.query(
        `SELECT count(*) FILTER (WHERE status = 'online')::int AS online, count(*) FILTER (WHERE status = 'offline')::int AS offline,
           count(*) FILTER (WHERE status = 'unpaired')::int AS unpaired
         FROM (SELECT ${SCREEN_STATUS} AS status FROM screens s WHERE deleted_at IS NULL) x`)
      const { rows: more } = await sql.query(
        `SELECT ${STORAGE_USED} AS used, storage_limit_bytes AS "limit",
           (SELECT count(*)::int FROM areas WHERE deleted_at IS NULL) AS areas,
           (SELECT count(*)::int FROM videos WHERE deleted_at IS NULL AND status = 'ready') AS videos,
           (SELECT count(*)::int FROM plays WHERE started_at >= (now() AT TIME ZONE $1)::date::timestamp AT TIME ZONE $1) AS plays
         FROM agents WHERE id = current_agent_id()`, [cfg.TIME_ZONE])
      const m = more[0]
      return { screens: rows[0], areas: m.areas, videos: m.videos, playsToday: m.plays, storage: { usedBytes: m.used, limitBytes: m.limit } }
    }))
}
