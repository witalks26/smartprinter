import { createServer } from 'node:net'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { runCleanup } from '../src/cleanup.js'
import { matchesType } from '../src/fileTypes.js'
import { limits } from '../src/limits.js'
import { orderNumber } from '../src/orderNumber.js'
import { Client, docx, EICAR, freshApp, JPG, newShop, options, pdf, sendOrder, startOrder, upload, zip } from './helpers.js'

let built: Awaited<ReturnType<typeof freshApp>>
let shop: Awaited<ReturnType<typeof newShop>>
beforeAll(async () => {
  built = await freshApp()
  shop = await newShop(built.app)
})
afterAll(() => built.app.close())
beforeEach(() => built.ctx.db.system.query('TRUNCATE rate_limits'))
const sql = (text: string, values?: unknown[]) => built.ctx.db.system.query(text, values)
const stored = (orderId: string) =>
  sql('SELECT shop_id FROM orders WHERE id = $1', [orderId]).then((r) => built.ctx.storage.list(`${r.rows[0].shop_id}/${orderId}/`))
const quiet = { info() {}, error() {} }

test('order numbers stay short', () => {
  expect([1, 27, 99, 100, 2574, 2575].map(orderNumber)).toEqual(['A-1', 'A-27', 'A-99', 'B-1', 'Z-99', 'AA-1'])
})

test('a PDF and a photo become one order with 4 pages', async () => {
  const order = await sendOrder(built, shop.slug, [{ name: 'notes.pdf', bytes: await pdf(3) }, { name: 'me.JPG', bytes: JPG }])
  expect(order.orderNumber).toMatch(/^A-\d+$/)
  const { json } = await shop.client.get(`/api/shop/orders/${order.orderId}`)
  expect(json).toMatchObject({
    orderNumber: order.orderNumber, customerName: 'Ravi', note: 'staple it', copies: 2, colour: 'colour', sides: 'double',
    paperSize: 'A4', totalPages: 4, pagesUnknown: false, fileCount: 2 })
  expect(json.files.map((f: any) => [f.status, f.pageCount, f.virusScanned])).toEqual([['clean', 3, true], ['clean', 1, true]])
  // The customer's secret link is not shown to the shop.
  expect(JSON.stringify(json)).not.toContain(order.token)
  // Sending twice keeps the number.
  expect((await order.customer.post(`/api/public/orders/${order.token}/submit`)).json.orderNumber).toBe(order.orderNumber)
})

test('numbers never repeat when many customers send at once', async () => {
  const bytes = JPG
  const drafts = await Promise.all(Array.from({ length: 12 }, async () => {
    const o = await startOrder(built.app, shop.slug, [{ name: 'a.jpg', bytes }])
    await upload(o.customer, o.token, o.fileIds[0]!, bytes)
    return o
  }))
  const numbers = await Promise.all(drafts.map(async (o) => (await o.customer.post(`/api/public/orders/${o.token}/submit`)).json.orderNumber))
  expect(new Set(numbers).size).toBe(12)
  await built.ctx.checker.idle()
})

test('limits: type, size, number of files, total size', async () => {
  const customer = new Client(built.app)
  const start = async (files: { name: string; size: number }[]) =>
    (await customer.post(`/api/public/shops/${shop.slug}/orders`, { ...options, files })).json.error
  const MB = 1024 * 1024
  for (const name of ['a.zip', 'a.exe', 'a.apk', 'a.html', 'a.js', 'a.pdf.exe', 'pdf', 'a.constructor']) {
    expect(await start([{ name, size: 10 }]), name).toBe('type_not_allowed')
  }
  expect(await start([{ name: 'a.pdf', size: 30 * MB }])).toBe('file_too_big')
  expect(await start(Array(11).fill({ name: 'a.pdf', size: 10 }))).toBe('too_many_files')
  expect(await start(Array(5).fill({ name: 'a.pdf', size: 24 * MB }))).toBe('order_too_big')
  expect(await start([{ name: 'a.pdf', size: 0 }])).toBe('file_empty')
  // Adding an 11th file later is caught as well.
  const { token } = (await customer.post(`/api/public/shops/${shop.slug}/orders`, { ...options, files: Array(10).fill({ name: 'a.pdf', size: 10 }) })).json
  expect((await customer.post(`/api/public/orders/${token}/files`, { name: 'k.pdf', size: 10 })).json.error).toBe('too_many_files')
})

test('the upload link takes only the declared type and size', async () => {
  const order = await startOrder(built.app, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  const { url, contentType } = (await order.customer.post(`/api/public/orders/${order.token}/files/${order.fileIds[0]}/url`)).json
  expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('600')
  const put = (body: Buffer, type: string) =>
    fetch(url, { method: 'PUT', headers: { 'content-type': type }, body: new Uint8Array(body) }).then((r) => r.status)
  expect(await put(Buffer.concat([JPG, JPG]), contentType)).toBe(403)
  expect(await put(JPG, 'text/html')).toBe(403)
  expect(await put(JPG, contentType)).toBe(200)
})

test('renamed files are recognised by their contents', async () => {
  const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(500)])
  const ole = (stream: string) => Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(100), Buffer.from(`${stream}\0`, 'utf16le')])
  expect(matchesType(exe, 'pdf')).toBe(false)
  expect(matchesType(Buffer.concat([exe, await pdf(1)]), 'pdf')).toBe(false)
  expect(matchesType(docx(), 'docx')).toBe(true)
  expect(matchesType(docx(), 'xlsx')).toBe(false)
  expect(matchesType(docx({ 'word/vbaProject.bin': 'x' }), 'docx')).toBe(false)
  expect(matchesType(zip({ 'a.txt': 'x' }), 'docx')).toBe(false)
  expect(matchesType(ole('WordDocument'), 'doc')).toBe(true)
  expect(matchesType(ole('WordDocument'), 'xls')).toBe(false)
  expect(matchesType(ole('Installer'), 'doc')).toBe(false)

  const order = await sendOrder(built, shop.slug, [{ name: 'setup.pdf', bytes: exe }])
  expect(order.submit.json.error).toBe('no_files')
  expect((await order.customer.get(`/api/public/orders/${order.token}`)).json.files[0]).toMatchObject({ status: 'failed', failReason: 'wrong_type' })
  expect(await stored(order.orderId)).toEqual([])
})

test('ClamAV catches the EICAR test virus; the file is deleted and never downloadable', async () => {
  const order = await sendOrder(built, shop.slug, [
    { name: 'letter.docx', bytes: docx({ 'word/eicar.txt': EICAR }) }, { name: 'ok.jpg', bytes: JPG }])
  const { json } = await shop.client.get(`/api/shop/orders/${order.orderId}`)
  expect(json.files.map((f: any) => [f.status, f.failReason])).toEqual([['failed', 'virus'], ['clean', null]])
  expect((await shop.client.get(`/api/shop/orders/${order.orderId}/files/${order.fileIds[0]}/url`)).status).toBe(404)
  expect(await stored(order.orderId)).toHaveLength(1)
  expect(json.fileCount).toBe(1)
})

test('reusing the upload link after the scan cannot swap the file', async () => {
  const good = JPG
  const evil = Buffer.from(good.map((b) => b ^ 0xff))
  const order = await startOrder(built.app, shop.slug, [{ name: 'a.jpg', bytes: good }])
  const link = await upload(order.customer, order.token, order.fileIds[0]!, good)
  await built.ctx.checker.idle()
  await order.customer.post(`/api/public/orders/${order.token}/submit`)
  expect((await fetch(link, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: new Uint8Array(evil) })).status).toBe(200)
  const { rows } = await sql('SELECT id FROM orders WHERE status_token = $1', [order.token])
  const { url } = (await shop.client.get(`/api/shop/orders/${rows[0].id}/files/${order.fileIds[0]}/url`)).json
  expect(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(good)).toBe(true)
})

test('no verdict from the scanner means no access, and it is retried', async () => {
  const silent = createServer((s) => { s.on('error', () => {}); s.end() }).listen(0)
  const port = (silent.address() as { port: number }).port
  const other = await freshApp({}, { CLAMAV_PORT: String(port) })
  try {
    const s = await newShop(other.app)
    const order = await sendOrder(other, s.slug, [{ name: 'a.jpg', bytes: JPG }])
    const file = async () => (await s.client.get(`/api/shop/orders/${order.orderId}`)).json.files[0].status
    expect(await file()).toBe('checking')
    expect((await s.client.get(`/api/shop/orders/${order.orderId}/files/${order.fileIds[0]}/url`)).status).toBe(404)
    // The first app of this file has a working scanner and shares the database.
    await sql("UPDATE order_files SET check_started_at = now() - interval '4 minutes'")
    await built.ctx.checker.retryStuck()
    await built.ctx.checker.idle()
    expect(await file()).toBe('clean')
  } finally {
    await other.app.close()
    silent.close()
    shop = await newShop(built.app) // freshApp emptied the tables
  }
})

test('with scanning off, files open but are marked, and types are still checked', async () => {
  const other = await freshApp({}, { SCANNER: 'off' })
  try {
    const s = await newShop(other.app)
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(500)])
    const order = await sendOrder(other, s.slug, [{ name: 'a.jpg', bytes: JPG }, { name: 'b.pdf', bytes: exe }])
    const { json } = await s.client.get(`/api/shop/orders/${order.orderId}`)
    expect(json.files.map((f: any) => [f.status, f.failReason, f.virusScanned])).toEqual([['clean', null, false], ['failed', 'wrong_type', false]])
    expect((await s.client.get(`/api/shop/orders/${order.orderId}/files/${order.fileIds[0]}/url`)).status).toBe(200)
  } finally {
    await other.app.close()
    shop = await newShop(built.app)
  }
})

test('locked PDFs are kept with unknown pages, broken ones are refused', async () => {
  const broken = Buffer.from('%PDF-1.7\nnothing here')
  const order = await sendOrder(built, shop.slug, [{ name: 'broken.pdf', bytes: broken }, { name: 'a.docx', bytes: docx() }, { name: 'locked.pdf', bytes: await pdf(2, 'secret') }])
  const { json } = await shop.client.get(`/api/shop/orders/${order.orderId}`)
  expect(json.files.map((f: any) => [f.status, f.failReason, f.pageCount])).toEqual([['failed', 'damaged', null], ['clean', null, null], ['clean', null, null]])
  expect(json).toMatchObject({ totalPages: 0, pagesUnknown: true })
})

test('shop B gets nothing of shop A, whatever ids it sends', async () => {
  const b = await newShop(built.app, 'Shop B')
  const order = await sendOrder(built, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  const base = `/api/shop/orders/${order.orderId}`
  expect((await shop.client.get(`${base}/files/${order.fileIds[0]}/url`)).status).toBe(200)
  const own = await sendOrder(built, b.slug, [{ name: 'b.jpg', bytes: JPG }])
  for (const url of [base, `${base}/files/${order.fileIds[0]}/url`, `${base}/files/${order.fileIds[0]}/url?inline=1`,
    `/api/shop/orders/${own.orderId}/files/${order.fileIds[0]}/url`]) {
    expect((await b.client.get(url)).status, url).toBe(404)
  }
  expect((await b.client.post(`${base}/status`, { to: 'approved' })).status).toBe(404)
  expect((await b.client.get(`/api/shop/orders?q=${order.orderNumber}`)).json.orders.every((o: any) => o.id === own.orderId)).toBe(true)
  expect((await shop.client.get(base)).json.status).toBe('received')
  expect((await new Client(built.app).get(base)).status).toBe(401)

  // The database itself refuses, even for a query that forgets the shop.
  const { rows } = await sql('SELECT id, shop_id FROM orders WHERE id = ANY($1)', [[order.orderId, own.orderId]])
  const shopB = rows.find((r) => r.id === own.orderId).shop_id
  const shopA = rows.find((r) => r.id === order.orderId).shop_id
  await built.ctx.db.forShop(shopB, async (s) => {
    for (const table of ['orders', 'order_files', 'order_events', 'daily_counters']) {
      expect((await s.query(`SELECT DISTINCT shop_id FROM ${table}`)).rows, table).toEqual([{ shop_id: shopB }])
    }
    expect((await s.query('SELECT id FROM shops')).rows).toEqual([{ id: shopB }])
    expect((await s.query("UPDATE orders SET note = 'x' WHERE id = $1", [order.orderId])).rowCount).toBe(0)
  })
  await expect(built.ctx.db.forShop(shopB, (s) => s.query('INSERT INTO daily_counters VALUES ($1, now(), 1)', [shopA]))).rejects.toThrow(/row-level security/)
  await expect(built.ctx.db.forShop(shopB, (s) => s.query('SELECT * FROM sessions'))).rejects.toThrow(/permission denied/)
})

test('download links stop working', async () => {
  const order = await sendOrder(built, shop.slug, [{ name: 'మార్కులు "1".jpg', bytes: JPG }])
  const { url } = (await shop.client.get(`/api/shop/orders/${order.orderId}/files/${order.fileIds[0]}/url`)).json
  expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('300')
  const res = await fetch(url)
  expect(res.status).toBe(200)
  expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''%E0/)
  const { rows } = await sql('SELECT storage_key FROM order_files WHERE id = $1', [order.fileIds[0]])
  const short = await built.ctx.storage.downloadUrl(rows[0].storage_key, { name: 'a.jpg', mimeType: 'image/jpeg', inline: false }, 1)
  expect((await fetch(short)).status).toBe(200)
  await new Promise((r) => setTimeout(r, 2500))
  expect((await fetch(short)).status).toBe(403)
  // Without a signature the bucket is closed.
  expect((await fetch(url.split('?')[0]!)).status).toBe(403)
})

test('status steps reach the customer; steps cannot go backwards', async () => {
  const order = await sendOrder(built, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  const set = (body: object) => shop.client.post(`/api/shop/orders/${order.orderId}/status`, body)
  for (const to of ['approved', 'printing', 'done']) expect((await set({ to })).status).toBe(200)
  expect((await set({ to: 'approved' })).json.error).toBe('status_changed')
  const seen = (await order.customer.get(`/api/public/orders/${order.token}`)).json
  expect(seen.events.map((e: any) => e.status)).toEqual(['received', 'approved', 'printing', 'done'])

  const second = await sendOrder(built, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  const reject = (body: object) => shop.client.post(`/api/shop/orders/${second.orderId}/status`, body)
  expect((await reject({ to: 'rejected' })).status).toBe(400)
  expect((await reject({ to: 'rejected', reason: 'Wrong file' })).status).toBe(200)
  expect((await second.customer.get(`/api/public/orders/${second.token}`)).json).toMatchObject({ status: 'rejected', rejectReason: 'Wrong file' })
})

test('neither side sees the other\'s contact details', async () => {
  const order = await sendOrder(built, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  for (const url of [`/api/public/shops/${shop.slug}`, `/api/public/orders/${order.token}`]) {
    const { res } = await order.customer.get(url)
    expect(res.body).not.toContain(shop.contact)
    expect(res.body).not.toMatch(/owner|phone|email/i)
  }
})

test('clean-up: finished, untouched and abandoned orders', async () => {
  await shop.client.call('PATCH', '/api/shop/settings', { retentionHours: 1 })
  const done = await sendOrder(built, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  const waiting = await sendOrder(built, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  const draft = await startOrder(built.app, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  await upload(draft.customer, draft.token, draft.fileIds[0]!, JPG)
  await built.ctx.checker.idle()
  const draftId = (await sql('SELECT id FROM orders WHERE status_token = $1', [draft.token])).rows[0].id
  const draftPrefix = (await sql('SELECT shop_id FROM orders WHERE id = $1', [draftId])).rows[0].shop_id + `/${draftId}/`
  await shop.client.post(`/api/shop/orders/${done.orderId}/status`, { to: 'approved' })
  await shop.client.post(`/api/shop/orders/${done.orderId}/status`, { to: 'done' })
  const run = () => runCleanup(built.ctx.db, built.ctx.storage, quiet)

  await run()
  expect(await stored(done.orderId)).toHaveLength(1) // not due yet
  await sql("UPDATE orders SET finished_at = now() - interval '61 minutes' WHERE id = $1", [done.orderId])
  await sql("UPDATE orders SET updated_at = now() - interval '73 hours' WHERE id = $1", [waiting.orderId])
  await sql("UPDATE orders SET created_at = now() - interval '3 hours' WHERE id = $1", [draftId])

  // Storage trouble leaves the order as it was, for the next run.
  const down = Object.create(built.ctx.storage, { deletePrefix: { value: async () => { throw new Error('down') } } })
  expect(await runCleanup(built.ctx.db, down, quiet)).toMatchObject({ orders: 0, failed: 3 })
  expect((await shop.client.get(`/api/shop/orders/${done.orderId}`)).json.filesDeleted).toBe(false)

  expect(await run()).toEqual({ orders: 2, drafts: 1, failed: 0 })
  for (const o of [done, waiting]) {
    expect(await stored(o.orderId)).toEqual([])
    expect((await shop.client.get(`/api/shop/orders/${o.orderId}`)).json).toMatchObject({
      filesDeleted: true, files: [], note: null, customerName: 'Ravi', totalPages: 1, fileCount: 1 })
  }
  expect(await built.ctx.storage.list(draftPrefix)).toEqual([])
  expect((await draft.customer.get(`/api/public/orders/${draft.token}`)).status).toBe(404)
})

test('21st order in an hour from one visitor is refused; other visitors are not', async () => {
  const start = () => startOrder(built.app, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  for (let i = 0; i < limits.rates.ordersPerIp[0]; i++) expect((await start()).status).toBe(201)
  expect((await start()).status).toBe(429)
  const { rows } = await sql('SELECT key FROM rate_limits')
  expect(JSON.stringify(rows)).not.toContain('127.0.0.1')
})
