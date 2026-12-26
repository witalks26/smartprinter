import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import rateLimitPlugin from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify'
import { ZodError } from 'zod'
import { Checker } from './checker.js'
import type { Config } from './config.js'
import type { Context } from './context.js'
import { Db } from './db.js'
import { ApiError } from './errors.js'
import { limits } from './limits.js'
import { createMailer, type Mailer } from './mail.js'
import { VideoTools } from './probe.js'
import { accountRoutes } from './routes/account.js'
import { adminRoutes } from './routes/admin.js'
import { playerRoutes } from './routes/player.js'
import { screenRoutes } from './routes/screens.js'
import { videoRoutes } from './routes/videos.js'
import { RunDates } from './runDates.js'
import { Storage } from './storage.js'

export interface Overrides {
  mailer?: Mailer
  logger?: FastifyServerOptions['logger']
}

export async function buildApp(cfg: Config, overrides: Overrides = {}) {
  const app: FastifyInstance = Fastify({
    // Believes X-Forwarded-* from the nearest N hops. Only safe when the server can be reached
    // through those proxies alone, as .env.example says.
    trustProxy: cfg.TRUST_PROXY_HOPS ? (_address: string, hop: number) => hop < cfg.TRUST_PROXY_HOPS : false,
    bodyLimit: 64 * 1024, // videos never pass through here
    logger: overrides.logger ?? {
      serializers: {
        // The route pattern, not the URL: ids in links are nobody's business. No bodies, no IP addresses.
        req: (req) => ({ method: req.method, route: req.routeOptions?.url }),
      },
    },
  })
  const db = new Db(cfg.DATABASE_URL)
  const storage = new Storage(cfg)
  const ctx: Context = {
    cfg, db, storage,
    checker: new Checker(db, storage, new VideoTools(cfg), app.log),
    runDates: new RunDates(db, cfg.TIME_ZONE),
    mailer: overrides.mailer ?? createMailer(cfg),
  }

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code })
    if (err instanceof ZodError) return reply.code(400).send({ error: 'bad_input' })
    // Postgres refused a value itself, such as text with a zero byte or an impossible date.
    if ((err as { code?: string }).code?.match(/^22...$/)) return reply.code(400).send({ error: 'bad_input' })
    const status = err.statusCode ?? 500
    if (status < 500) return reply.code(status).send({ error: status === 429 ? 'too_many' : 'bad_input' })
    // Message and stack only. Database errors can carry row values in other fields.
    req.log.error({ err: { message: err.message, stack: err.stack } }, 'request failed')
    return reply.code(500).send({ error: 'server_error' })
  })

  const files = new URL(cfg.S3_ENDPOINT).origin
  const production = cfg.NODE_ENV === 'production'
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', files],
        mediaSrc: [files, 'blob:'],
        connectSrc: ["'self'", files],
        manifestSrc: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        baseUri: ["'none'"],
      },
    },
    hsts: production && { includeSubDomains: false },
  })
  await app.register(cookie)
  await app.register(rateLimitPlugin, { max: limits.requestsPerIpPerMinute, timeWindow: '1 minute' })

  app.addHook('onRequest', async (req, reply) => {
    if (production && cfg.TRUST_PROXY_HOPS && req.protocol !== 'https' && req.url !== '/healthz') {
      return reply.redirect(cfg.APP_ORIGIN + req.url, 308)
    }
    // With the per-session token this stops other sites from acting for a signed-in agent.
    // Players are not browsers: they send a device token and no cookies, so there is nothing to protect.
    const player = req.routeOptions.url?.startsWith('/api/player/')
    if (!player && req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== cfg.APP_ORIGIN) {
      throw new ApiError(403, 'bad_origin')
    }
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store')
  })

  app.get('/healthz', async () => {
    await db.system.query('SELECT 1')
    return { ok: true }
  })
  await accountRoutes(app, ctx)
  await screenRoutes(app, ctx)
  await videoRoutes(app, ctx)
  await playerRoutes(app, ctx)
  await adminRoutes(app, ctx)

  const web = fileURLToPath(new URL('../../web/dist/', import.meta.url))
  if (existsSync(web)) {
    await app.register(fastifyStatic, {
      root: web,
      cacheControl: false,
      preCompressed: true,
      setHeaders(reply, path) {
        reply.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
      },
    })
  }
  app.setNotFoundHandler((req, reply) => {
    const page = req.method === 'GET' && !req.url.startsWith('/api/') && !/\.\w+$/.test(req.url.split('?')[0]!)
    if (page && existsSync(web)) return reply.header('cache-control', 'no-cache').sendFile('index.html')
    return reply.code(404).send({ error: 'not_found' })
  })

  app.addHook('onClose', async () => {
    await ctx.checker.stop()
    await db.close()
  })
  return { app, ctx }
}
