import { PDFDocument } from './pdf.js'
import { buildApp, type Overrides } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { Db, migrate } from '../src/db.js'

export const testEnv = {
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://localhost:3000',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://scanprint:scanprint@localhost:5432/scanprint_test',
  APP_SECRET: 'test-secret-test-secret-test-secret-test',
  S3_ENDPOINT: process.env.TEST_S3_ENDPOINT ?? 'http://127.0.0.1:9000',
  S3_BUCKET: 'scanprint-test',
  S3_ACCESS_KEY_ID: 'minioadmin',
  S3_SECRET_ACCESS_KEY: 'minioadmin',
}

export async function freshApp(overrides: Overrides = {}, env: Record<string, string> = {}) {
  const cfg = loadConfig({ ...testEnv, ...env })
  if (!/_test$/.test(new URL(cfg.DATABASE_URL).pathname)) throw new Error('tests wipe the database: its name must end in _test')
  const db = new Db(cfg.DATABASE_URL)
  await migrate(db)
  await db.system.query('TRUNCATE shops, platform_admins, rate_limits CASCADE')
  await db.close()
  const built = await buildApp(cfg, { logger: false, ...overrides })
  await built.app.ready()
  return built
}
type App = Awaited<ReturnType<typeof freshApp>>['app']

/** A browser-like client: keeps cookies and sends the CSRF token. */
export class Client {
  cookies: Record<string, string> = {}
  csrf = ''
  constructor(private app: App, private headers: Record<string, string> = {}) {}
  async call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.inject({
      method, url, cookies: this.cookies, payload: body as object | undefined,
      headers: { origin: testEnv.APP_ORIGIN, 'x-csrf-token': this.csrf, ...this.headers, ...headers },
    })
    for (const c of res.cookies) this.cookies[c.name] = c.value
    let json: any
    try { json = res.json() } catch { /* a file or an empty reply */ }
    return { status: res.statusCode, json, res }
  }
  get = (url: string) => this.call('GET', url)
  post = (url: string, body: unknown = {}, headers?: Record<string, string>) => this.call('POST', url, body, headers)
}

let n = 0
export async function newShop(app: App, shopName = 'Ravi Xerox') {
  const client = new Client(app)
  const contact = `owner${++n}@example.com`
  const res = await client.post('/api/shop/signup', {
    shopName, area: 'Ameerpet', city: 'Hyderabad', ownerName: 'Owner', contact, password: 'correct horse',
  })
  if (res.status !== 201) throw new Error(`signup failed: ${res.res.body}`)
  const me = (await client.get('/api/shop/me')).json
  client.csrf = me.csrf
  return { client, contact, slug: me.shop.slug as string }
}

export interface TestFile { name: string; bytes: Buffer }
export const options = { customerName: 'Ravi', note: 'staple it', copies: 2, colour: 'colour', sides: 'double', paperSize: 'A4' }

export async function startOrder(app: App, slug: string, files: TestFile[], customer = new Client(app)) {
  const res = await customer.post(`/api/public/shops/${slug}/orders`, {
    ...options, files: files.map((f) => ({ name: f.name, size: f.bytes.length })),
  })
  return { customer, ...res, token: res.json?.token as string, fileIds: (res.json?.fileIds ?? []) as string[] }
}

/** Uploads straight to storage with the signed URL, as the browser does. */
export async function upload(customer: Client, token: string, fileId: string, bytes: Buffer) {
  const { json } = await customer.post(`/api/public/orders/${token}/files/${fileId}/url`)
  const put = await fetch(json.url, { method: 'PUT', headers: { 'content-type': json.contentType }, body: new Uint8Array(bytes) })
  if (!put.ok) throw new Error(`upload failed: ${put.status} ${await put.text()}`)
  await customer.post(`/api/public/orders/${token}/files/${fileId}/uploaded`)
  return json.url as string
}

export async function sendOrder(built: { app: App; ctx: { checker: { idle(): Promise<void> } } }, slug: string, files: TestFile[]) {
  const order = await startOrder(built.app, slug, files)
  for (const [i, f] of files.entries()) await upload(order.customer, order.token, order.fileIds[i]!, f.bytes)
  await built.ctx.checker.idle()
  const submit = await order.customer.post(`/api/public/orders/${order.token}/submit`)
  const { rows } = await (built as any).ctx.db.system.query('SELECT id FROM orders WHERE status_token = $1', [order.token])
  return { ...order, submit, orderNumber: submit.json.orderNumber as string, orderId: rows[0].id as string }
}

export const pdf = PDFDocument
export const JPG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'

/** A ZIP with stored entries, enough to pass for an Office file (or a plain ZIP). */
export function zip(entries: Record<string, string>) {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text)
    let crc = ~0
    for (const byte of data) {
      crc ^= byte
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    common.writeUInt32LE(~crc >>> 0, 10)
    common.writeUInt32LE(data.length, 14)
    common.writeUInt32LE(data.length, 18)
    common.writeUInt16LE(name.length, 22)
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, Buffer.from(name), data])
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    central.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00'), common, tail, Buffer.from(name)]))
    locals.push(local)
    offset += local.length
  }
  const end = Buffer.alloc(18)
  end.writeUInt16LE(central.length, 4)
  end.writeUInt16LE(central.length, 6)
  end.writeUInt32LE(central.reduce((s, c) => s + c.length, 0), 8)
  end.writeUInt32LE(offset, 12)
  return Buffer.concat([...locals, ...central, Buffer.from('PK\x05\x06'), end])
}
export const docx = (extra: Record<string, string> = {}) =>
  zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w:document/>', ...extra })
