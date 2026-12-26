import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { isIPv6 } from 'node:net'
import { hash, verify } from '@node-rs/argon2'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Config } from './config.js'
import type { Context } from './context.js'
import type { Sql } from './db.js'
import { ApiError } from './errors.js'

export const randomToken = () => randomBytes(32).toString('base64url')
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

export const hashPassword = (password: string) => hash(password) // argon2id
let decoy: Promise<string> | undefined
/** Spends the same time whether or not the account exists. */
export async function checkPassword(stored: string | undefined, password: string) {
  const ok = await verify(stored ?? (await (decoy ??= hashPassword(randomToken()))), password)
  return ok && stored !== undefined
}

const DAY = 24 * 60 * 60
const KINDS = {
  agent: { cookie: 'ds_agent', column: 'agent_id', seconds: 30 * DAY },
  admin: { cookie: 'ds_admin', column: 'admin_id', seconds: DAY / 2 },
} as const
type Kind = keyof typeof KINDS

const cookieName = (cfg: Config, kind: Kind) =>
  (cfg.NODE_ENV === 'production' ? '__Host-' : '') + KINDS[kind].cookie
const cookieOptions = (cfg: Config) =>
  ({ path: '/', httpOnly: true, sameSite: 'lax', secure: cfg.NODE_ENV === 'production' }) as const

export async function startSession(ctx: Context, reply: FastifyReply, kind: Kind, id: string) {
  const token = randomToken()
  const { column, seconds } = KINDS[kind]
  await ctx.db.system.query(
    `INSERT INTO sessions (token_hash, ${column}, csrf_token, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4))`,
    [sha256(token), id, randomToken(), seconds],
  )
  reply.setCookie(cookieName(ctx.cfg, kind), token, { ...cookieOptions(ctx.cfg), maxAge: seconds })
}

export async function endSession(ctx: Context, req: FastifyRequest, reply: FastifyReply, kind: Kind) {
  const token = req.cookies[cookieName(ctx.cfg, kind)]
  if (token) await ctx.db.system.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)])
  reply.clearCookie(cookieName(ctx.cfg, kind), cookieOptions(ctx.cfg))
}

export interface Session {
  id: string
  csrf: string
}

/** The agent or admin id comes only from the session cookie, never from the request body or URL. */
export async function requireSession(ctx: Context, req: FastifyRequest, kind: Kind): Promise<Session> {
  const token = req.cookies[cookieName(ctx.cfg, kind)]
  if (!token) throw new ApiError(401, 'signed_out')
  const { column } = KINDS[kind]
  const { rows } = await ctx.db.system.query(
    `SELECT s.${column} AS id, s.csrf_token, agents.status, agents.last_active_at
     FROM sessions s LEFT JOIN agents ON agents.id = s.agent_id
     WHERE s.token_hash = $1 AND s.${column} IS NOT NULL AND s.expires_at > now()`,
    [sha256(token)],
  )
  const row = rows[0]
  if (!row) throw new ApiError(401, 'signed_out')
  if (req.method !== 'GET' && !sameText(req.headers['x-csrf-token'], row.csrf_token)) {
    throw new ApiError(403, 'bad_csrf')
  }
  if (row.status === 'suspended') throw new ApiError(403, 'suspended')
  if (kind === 'agent' && Date.now() - row.last_active_at > 5 * 60_000) {
    await ctx.db.system.query('UPDATE agents SET last_active_at = now() WHERE id = $1', [row.id])
  }
  return { id: row.id, csrf: row.csrf_token }
}

function sameText(given: unknown, expected: string) {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Creates a one-hour, single-use reset link. Older links for the agent stop working. */
export async function createResetLink(cfg: Config, sql: Sql, agentId: string) {
  const token = randomToken()
  await sql.query('DELETE FROM password_resets WHERE agent_id = $1', [agentId])
  await sql.query(
    "INSERT INTO password_resets (token_hash, agent_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
    [sha256(token), agentId],
  )
  // After the # so the token never reaches server or proxy logs.
  return `${cfg.APP_ORIGIN}/reset#${token}`
}

/** Visitor key for rate limits. Hashed so that no IP address is stored. IPv6 counts per /64 network. */
export function visitorKey(cfg: Config, req: FastifyRequest) {
  let ip = req.ip.replace(/^::ffff:(?=\d+\.)/, '')
  if (isIPv6(ip)) {
    const [head = '', tail] = ip.split('::')
    const start = head.split(':').filter(Boolean)
    const end = tail?.split(':').filter(Boolean) ?? []
    const full = tail === undefined ? start : [...start, ...Array(8 - start.length - end.length).fill('0'), ...end]
    ip = full.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')
  }
  return createHmac('sha256', cfg.APP_SECRET).update(ip).digest('hex').slice(0, 32)
}

export async function rateLimit(ctx: Context, key: string, [max, seconds]: readonly [number, number]) {
  const { rows } = await ctx.db.system.query(
    `INSERT INTO rate_limits AS r (key, window_end, hits) VALUES ($1, now() + make_interval(secs => $2), 1)
     ON CONFLICT (key) DO UPDATE SET
       hits = CASE WHEN r.window_end < now() THEN 1 ELSE r.hits + 1 END,
       window_end = CASE WHEN r.window_end < now() THEN excluded.window_end ELSE r.window_end END
     RETURNING hits`,
    [key, seconds],
  )
  if (rows[0].hits > max) throw new ApiError(429, 'too_many')
}

/** Runs a panel request as its signed-in agent. Row-level security hides every other agent's rows. */
export async function asAgent<T>(ctx: Context, req: FastifyRequest, fn: (sql: Sql, agentId: string) => Promise<T>): Promise<T> {
  const { id } = await requireSession(ctx, req, 'agent')
  return ctx.db.forAgent(id, (sql) => fn(sql, id))
}
