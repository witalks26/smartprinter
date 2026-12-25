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
import { Live } from './live.js'
import { createMailer, type Mailer } from './mail.js'
import { adminRoutes } from './routes/admin.js'
import { customerRoutes } from './routes/customer.js'
import { shopAccountRoutes } from './routes/shopAccount.js'
import { shopOrderRoutes } from './routes/shopOrders.js'
import { createScanner, type Scan } from './scanner.js'
import { Storage } from './storage.js'

export interface Overrides {
  scan?: Scan
  mailer?: Mailer
  logger?: FastifyServerOptions['logger']
}

export async function buildApp(cfg: Config, overrides: Overrides = {}) {
  const app: FastifyInstance = Fastify({
    // Believes X-Forwarded-* from the nearest N hops. Only safe when the server can be reached
    // through those proxies alone, as .env.example says.
    trustProxy: cfg.TRUST_PROXY_HOPS ? (_address: string, hop: number) => hop < cfg.TRUST_PROXY_HOPS : false,
    bodyLimit: 64 * 1024, // files never pass through here
    logger: overrides.logger ?? {
      serializers: {
        // The route pattern, not the URL: order links hold secret tokens. No bodies, no IP addresses.
        req: (req) => ({ method: req.method, route: req.routeOptions?.url }),
      },
    },
  })
  const db = new Db(cfg.DATABASE_URL)
  const storage = new Storage(cfg)
  const ctx: Context = {
    cfg, db, storage,
    checker: new Checker(db, storage, overrides.scan ?? createScanner(cfg), app.log),
    live: new Live(cfg.DATABASE_URL),
    mailer: overrides.mailer ?? createMailer(cfg),
  }

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: err.code })
    if (err instanceof ZodError) return reply.code(400).send({ error: 'bad_input' })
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
        // The app's own address is written out as well as 'self': the PDF preview runs in a
        // sandboxed frame with no origin of its own, where browsers differ on what 'self' means.
        scriptSrc: ["'self'", cfg.APP_ORIGIN, "'wasm-unsafe-eval'"],
        styleSrc: ["'self'", cfg.APP_ORIGIN, "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', files],
        fontSrc: ["'self'", cfg.APP_ORIGIN, 'data:', 'blob:'],
        connectSrc: ["'self'", cfg.APP_ORIGIN, files],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        frameSrc: ["'self'"],
        frameAncestors: ["'self'"],
        formAction: ["'self'"],
        baseUri: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // the sandboxed preview loads our scripts
    crossOriginEmbedderPolicy: false,
    hsts: production && { includeSubDomains: false },
  })
  await app.register(cookie)
  await app.register(rateLimitPlugin, { max: limits.requestsPerIpPerMinute, timeWindow: '1 minute' })

  app.addHook('onRequest', async (req, reply) => {
    if (production && cfg.TRUST_PROXY_HOPS && req.protocol !== 'https' && req.url !== '/healthz') {
      return reply.redirect(cfg.APP_ORIGIN + req.url, 308)
    }
    // With the per-session token this stops other sites from acting for a signed-in shop.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== cfg.APP_ORIGIN) {
      throw new ApiError(403, 'bad_origin')
    }
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store')
  })

  app.get('/healthz', async () => {
    await db.system.query('SELECT 1')
    return { ok: true }
  })
  await shopAccountRoutes(app, ctx)
  await shopOrderRoutes(app, ctx)
  await customerRoutes(app, ctx)
  await adminRoutes(app, ctx)

  const web = fileURLToPath(new URL('../../web/dist/', import.meta.url))
  if (existsSync(web)) {
    await app.register(fastifyStatic, {
      root: web,
      cacheControl: false,
      preCompressed: true,
      setHeaders(reply, path) {
        reply.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
        // Public code and fonts only, needed by the sandboxed preview frame.
        if (/\/(assets|pdfjs)\//.test(path)) reply.header('access-control-allow-origin', '*')
      },
    })
  }
  app.setNotFoundHandler((req, reply) => {
    const page = req.method === 'GET' && !req.url.startsWith('/api/') && !/\.\w+$/.test(req.url.split('?')[0]!)
    if (page && existsSync(web)) return reply.header('cache-control', 'no-cache').sendFile('index.html')
    return reply.code(404).send({ error: 'not_found' })
  })

  app.addHook('onReady', () => ctx.live.start())
  // Open event streams would otherwise hold up a shutdown.
  app.addHook('preClose', () => ctx.live.stop())
  app.addHook('onClose', async () => {
    await ctx.checker.stop()
    await db.close()
  })
  return { app, ctx }
}
