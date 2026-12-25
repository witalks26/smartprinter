import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  checkPassword, createResetLink, endSession, hashPassword, rateLimit, requireSession, sha256, startSession, visitorKey,
} from '../auth.js'
import type { Context } from '../context.js'
import { ApiError } from '../errors.js'
import { limits, PAPER_SIZES, RETENTION_HOURS } from '../limits.js'
import { publish } from '../live.js'
import { makePoster, makeQrPng } from '../poster.js'
import { freeSlug, lockSlugs, SLUG, slugTaken } from '../slug.js'

/** Accepts one field holding an email or a phone. Ten-digit numbers are Indian mobiles. */
export function parseContact(raw: string): { email: string } | { phone: string } {
  const value = raw.trim()
  if (value.includes('@')) {
    const email = z.email().max(200).safeParse(value.toLowerCase())
    if (email.success) return { email: email.data }
  } else if (/^\+?[\d\s()-]+$/.test(value)) {
    const digits = value.replace(/\D/g, '').replace(/^0+/, '')
    if (/^[6-9]\d{9}$/.test(digits)) return { phone: `+91${digits}` }
    if (digits.length >= 11 && digits.length <= 15) return { phone: `+${digits}` }
  }
  throw new ApiError(400, 'bad_contact')
}

const text = (max: number) => z.string().trim().min(1).max(max)
const password = z.string().min(8).max(200)
const signupBody = z.object({
  shopName: text(80), area: text(80), city: text(80), ownerName: text(80), contact: text(200), password,
})

export async function shopAccountRoutes(app: FastifyInstance, ctx: Context) {
  const { db, cfg } = ctx

  app.post('/api/shop/signup', async (req, reply) => {
    const body = signupBody.parse(req.body)
    const contact = parseContact(body.contact)
    await rateLimit(ctx, `signup:${visitorKey(cfg, req)}`, limits.rates.signupPerIp)
    const passwordHash = await hashPassword(body.password)
    const shopId = await db.tx(async (sql) => {
      await lockSlugs(sql)
      const slug = await freeSlug(sql, body.shopName)
      const { rows } = await sql.query(
        `INSERT INTO shops (slug, name, area, city, owner_name, email, phone, password_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
        [slug, body.shopName, body.area, body.city, body.ownerName,
          'email' in contact ? contact.email : null, 'phone' in contact ? contact.phone : null, passwordHash],
      )
      if (!rows[0]) throw new ApiError(409, 'contact_taken')
      return rows[0].id as string
    })
    await startSession(ctx, reply, 'shop', shopId)
    return reply.code(201).send({ ok: true })
  })

  app.post('/api/shop/login', async (req, reply) => {
    const body = z.object({ contact: text(200), password: z.string().min(1).max(200) }).parse(req.body)
    const contact = parseContact(body.contact)
    const value = 'email' in contact ? contact.email : contact.phone
    await rateLimit(ctx, `login:${visitorKey(cfg, req)}`, limits.rates.loginPerIp)
    await rateLimit(ctx, `login-account:${sha256(value)}`, limits.rates.loginPerAccount)
    const { rows } = await db.system.query('SELECT id, password_hash FROM shops WHERE email = $1 OR phone = $1', [value])
    if (!(await checkPassword(rows[0]?.password_hash, body.password))) throw new ApiError(401, 'bad_login')
    await startSession(ctx, reply, 'shop', rows[0].id)
    return { ok: true }
  })

  app.post('/api/shop/logout', async (req, reply) => {
    await requireSession(ctx, req, 'shop')
    await endSession(ctx, req, reply, 'shop')
    return { ok: true }
  })

  // Always answers the same, so it does not reveal who has an account.
  app.post('/api/shop/forgot', async (req) => {
    const { contact: raw } = z.object({ contact: text(200) }).parse(req.body)
    const contact = parseContact(raw)
    await rateLimit(ctx, `forgot:${visitorKey(cfg, req)}`, limits.rates.forgotPerIp)
    if ('email' in contact) {
      await rateLimit(ctx, `forgot-account:${sha256(contact.email)}`, limits.rates.forgotPerAccount)
      const { rows } = await db.system.query('SELECT id FROM shops WHERE email = $1', [contact.email])
      if (rows[0]) {
        const link = await db.tx((sql) => createResetLink(cfg, sql, rows[0].id))
        // Not awaited: waiting for the mail server would show that the account exists.
        ctx.mailer
          .send(contact.email, 'Reset your ScanPrint password',
            `Open this link within 1 hour to choose a new password:\n\n${link}\n\nIf you did not ask for this, ignore this email.`)
          .catch((err) => req.log.error({ err: (err as Error).message }, 'reset email failed'))
      }
    }
    return { emailEnabled: ctx.mailer.enabled }
  })

  app.post('/api/shop/reset', async (req) => {
    const body = z.object({ token: z.string().min(20).max(100), password }).parse(req.body)
    await rateLimit(ctx, `login:${visitorKey(cfg, req)}`, limits.rates.loginPerIp)
    const passwordHash = await hashPassword(body.password)
    await db.tx(async (sql) => {
      const { rows } = await sql.query(
        'DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING shop_id',
        [sha256(body.token)],
      )
      if (!rows[0]) throw new ApiError(400, 'bad_reset')
      await sql.query('UPDATE shops SET password_hash = $1 WHERE id = $2', [passwordHash, rows[0].shop_id])
      await sql.query('DELETE FROM sessions WHERE shop_id = $1', [rows[0].shop_id])
    })
    return { ok: true }
  })

  // The one call that still answers a suspended shop, so its screen can say why.
  app.get('/api/shop/me', async (req) => {
    const session = await requireSession(ctx, req, 'shop')
    const shop = await db.forShop(session.id, async (sql) => (await sql.query('SELECT * FROM shops WHERE id = current_shop_id()')).rows[0])
    return {
      csrf: session.csrf,
      suspended: session.suspended,
      shop: {
        name: shop.name, area: shop.area, city: shop.city, ownerName: shop.owner_name, contact: shop.email ?? shop.phone,
        slug: shop.slug, url: `${cfg.APP_ORIGIN}/s/${shop.slug}`, canChangeSlug: shop.previous_slug === null,
        paused: shop.status === 'paused', retentionHours: shop.retention_hours, paperSizes: shop.paper_sizes_enabled,
      },
      options: { paperSizes: PAPER_SIZES, retentionHours: RETENTION_HOURS },
    }
  })

  const signedIn = async (req: Parameters<typeof requireSession>[1]) => {
    const session = await requireSession(ctx, req, 'shop')
    if (session.suspended) throw new ApiError(403, 'suspended')
    return session.id
  }

  app.patch('/api/shop/settings', async (req) => {
    const shopId = await signedIn(req)
    const body = z
      .object({
        name: text(80),
        paused: z.boolean(),
        retentionHours: z.union(RETENTION_HOURS.map((h) => z.literal(h))),
        paperSizes: z.array(z.enum(PAPER_SIZES)).min(1),
      })
      .partial()
      .parse(req.body)
    await db.forShop(shopId, async (sql) => {
      await sql.query(
        `UPDATE shops SET name = coalesce($1, name), status = coalesce($2, status),
           retention_hours = coalesce($3, retention_hours), paper_sizes_enabled = coalesce($4, paper_sizes_enabled)
         WHERE id = current_shop_id()`,
        [body.name ?? null, body.paused === undefined ? null : body.paused ? 'paused' : 'active', body.retentionHours ?? null,
          body.paperSizes ? PAPER_SIZES.filter((p) => body.paperSizes!.includes(p)) : null],
      )
      await publish(sql, { shopId, kind: 'shop' })
    })
    return { ok: true }
  })

  app.post('/api/shop/slug', async (req) => {
    const shopId = await signedIn(req)
    const { slug } = z.object({ slug: z.string().trim().toLowerCase().min(3).max(40).regex(SLUG) }).parse(req.body)
    await db.tx(async (sql) => {
      await lockSlugs(sql)
      if (await slugTaken(sql, slug)) throw new ApiError(409, 'slug_taken')
      const { rowCount } = await sql.query(
        'UPDATE shops SET previous_slug = slug, slug = $1 WHERE id = $2 AND previous_slug IS NULL', [slug, shopId])
      if (!rowCount) throw new ApiError(409, 'slug_used')
      await publish(sql, { shopId, kind: 'shop' })
    })
    return { ok: true }
  })

  app.get('/api/shop/poster.pdf', async (req, reply) => {
    const { name, slug } = await posterShop(await signedIn(req))
    return reply
      .type('application/pdf')
      .header('content-disposition', `attachment; filename="poster-${slug}.pdf"`)
      .send(await makePoster(name, `${cfg.APP_ORIGIN}/s/${slug}`))
  })

  app.get('/api/shop/qr.png', async (req, reply) => {
    const { slug } = await posterShop(await signedIn(req))
    return reply
      .type('image/png')
      .header('content-disposition', `attachment; filename="qr-${slug}.png"`)
      .send(await makeQrPng(`${cfg.APP_ORIGIN}/s/${slug}`))
  })

  const posterShop = (shopId: string): Promise<{ name: string; slug: string }> =>
    db.forShop(shopId, async (sql) => (await sql.query('SELECT name, slug FROM shops WHERE id = current_shop_id()')).rows[0])
}
