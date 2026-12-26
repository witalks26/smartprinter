import { execFileSync } from 'node:child_process'
import { buildApp, type Overrides } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { Db, migrate } from '../src/db.js'

export const testEnv = {
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://localhost:3000',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://signage:signage@localhost:5432/signage_test',
  APP_SECRET: 'test-secret-test-secret-test-secret-test',
  S3_ENDPOINT: process.env.TEST_S3_ENDPOINT ?? 'http://127.0.0.1:9000',
  S3_BUCKET: 'signage-test',
  S3_ACCESS_KEY_ID: 'minioadmin',
  S3_SECRET_ACCESS_KEY: 'minioadmin',
}

export async function freshApp(overrides: Overrides = {}) {
  const cfg = loadConfig(testEnv)
  if (!/_test$/.test(new URL(cfg.DATABASE_URL).pathname)) throw new Error('tests wipe the database: its name must end in _test')
  const db = new Db(cfg.DATABASE_URL)
  await migrate(db)
  await db.system.query('TRUNCATE agents, platform_admins, rate_limits, run_date_state CASCADE')
  await db.close()
  const built = await buildApp(cfg, { logger: false, ...overrides })
  await built.app.ready()
  return built
}
export type Built = Awaited<ReturnType<typeof freshApp>>
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

/** A browser-like client: keeps cookies and sends the CSRF token. */
export class Client {
  cookies: Record<string, string> = {}
  csrf = ''
  constructor(private app: Built['app'], private address = '10.0.0.1') {}
  async call(method: Method, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.inject({
      method, url, cookies: this.cookies, payload: body as object | undefined, remoteAddress: this.address,
      headers: { origin: testEnv.APP_ORIGIN, 'x-csrf-token': this.csrf, ...headers },
    })
    for (const c of res.cookies) this.cookies[c.name] = c.value
    let json: any
    try { json = res.json() } catch { /* an empty reply */ }
    return { status: res.statusCode, json, res }
  }
  get = (url: string) => this.call('GET', url)
  post = (url: string, body: unknown = {}, headers?: Record<string, string>) => this.call('POST', url, body, headers)
  put = (url: string, body: unknown) => this.call('PUT', url, body)
  patch = (url: string, body: unknown) => this.call('PATCH', url, body)
  delete = (url: string) => this.call('DELETE', url)
}

let n = 0
export async function newAgent({ app }: Built, businessName = 'City Screens') {
  const client = new Client(app, `10.1.0.${++n}`)
  const contact = `agent${n}@example.com`
  const res = await client.post('/api/auth/signup', { businessName, city: 'Hyderabad', ownerName: 'Owner', contact, password: 'correct horse' })
  if (res.status !== 201) throw new Error(`signup failed: ${res.res.body}`)
  client.csrf = (await client.get('/api/auth/me')).json.csrf
  return Object.assign(client, { contact })
}
export type Agent = Awaited<ReturnType<typeof newAgent>>

export const addArea = async (agent: Client, name: string) => (await agent.post('/api/areas', { name })).json.area.id as string
export const addScreen = async (agent: Client, areaId: string, name: string) =>
  (await agent.post('/api/screens', { areaId, name })).json.screen as { id: string; pairingCode: string }

/** A TV box: no cookies, no Origin header, only its device token. */
export class Box {
  constructor(private app: Built['app'], public token = '', private address = `10.2.${Math.floor(++n / 250)}.${n % 250}`) {}
  async call(method: Method, url: string, body?: unknown) {
    const res = await this.app.inject({
      method, url, payload: body as object | undefined, remoteAddress: this.address,
      headers: this.token ? { authorization: `Bearer ${this.token}` } : {},
    })
    return { status: res.statusCode, json: res.body ? res.json() : undefined }
  }
  async pair(code: string) {
    const res = await this.call('POST', '/api/player/pair', { code, device_info: { model: 'Test box' } })
    if (res.status === 200) this.token = res.json.device_token
    return res
  }
  playlist = (version?: number) => this.call('GET', `/api/player/playlist${version === undefined ? '' : `?version=${version}`}`)
  /** Video ids in playing order. */
  playing = async () => (await this.playlist()).json.items.map((i: { video_id: string }) => i.video_id) as string[]
}

const cache = new Map<string, Buffer>()
/** A real video made by ffmpeg: a flat colour, so even 4K is small and quick. */
export function makeVideo(o: { size?: string; seconds?: number; fps?: number; codec?: string; audio?: string; extra?: string[] } = {}) {
  const { size = '1920x1080', seconds = 6, fps = 25, codec = 'libx264', audio, extra = [] } = o
  const key = JSON.stringify(o)
  if (!cache.has(key)) {
    const file = `/tmp/signage-test-${process.pid}-${cache.size}.mp4`
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=teal:s=${size}:r=${fps}:d=${seconds}`,
      ...(audio ? ['-f', 'lavfi', '-i', `sine=d=${seconds}`, '-c:a', audio] : []),
      '-c:v', codec, '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...extra, file,
    ], { stdio: ['ignore', 'ignore', 'ignore'] })
    cache.set(key, execFileSync('cat', [file], { maxBuffer: 1e9 }))
    execFileSync('rm', [file])
  }
  return cache.get(key)!
}

export const details = { title: 'Ad', advertiserName: 'Sri Sai Builders', runFrom: null as string | null, runUntil: null as string | null }

/** Uploads straight to storage with the signed links, as the browser does. */
export async function sendParts(parts: { number: number; sizeBytes: number; url: string }[], bytes: Buffer) {
  let at = 0
  for (const part of parts) {
    const put = await fetch(part.url, { method: 'PUT', body: new Uint8Array(bytes.subarray(at, (at += part.sizeBytes))) })
    if (!put.ok) throw new Error(`upload failed: ${put.status} ${await put.text()}`)
  }
}

export async function uploadVideo(built: Built, agent: Client, bytes = makeVideo(), more: Partial<typeof details> & { fileName?: string } = {}) {
  const started = await agent.post('/api/videos/upload', { ...details, fileName: 'ad.mp4', sizeBytes: bytes.length, ...more })
  if (started.status !== 201) throw new Error(`upload refused: ${started.res.body}`)
  await sendParts(started.json.parts, bytes)
  const done = await agent.post(`/api/videos/${started.json.id}/complete`)
  if (done.status !== 200) throw new Error(`complete failed: ${done.res.body}`)
  await built.ctx.checker.idle()
  return started.json.id as string
}
export const videoOf = async (agent: Client, id: string) =>
  (await agent.get('/api/videos')).json.videos.find((v: { id: string }) => v.id === id)

/** A date some days from today in the app's time zone. */
export function dayFromNow(days: number) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.now() + days * 86_400_000))
}
