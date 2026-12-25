import { afterAll, beforeAll, expect, test } from 'vitest'
import { hashPassword } from '../src/auth.js'
import { loadConfig } from '../src/config.js'
import { Client, freshApp, JPG, newShop, sendOrder, startOrder, testEnv } from './helpers.js'

let built: Awaited<ReturnType<typeof freshApp>>
let admin: Client
beforeAll(async () => {
  built = await freshApp()
  await built.ctx.db.system.query('INSERT INTO platform_admins (email, password_hash) VALUES ($1, $2)', ['me@example.com', await hashPassword('a long password')])
  admin = new Client(built.app)
  expect((await admin.post('/api/admin/login', { email: 'Me@example.com', password: 'a long password' })).status).toBe(200)
  admin.csrf = (await admin.get('/api/admin/shops')).json.csrf
})
afterAll(() => built.app.close())

test('admin sees figures, and shop and admin logins do not mix', async () => {
  const shop = await newShop(built.app)
  const order = await sendOrder(built, shop.slug, [{ name: 'a.jpg', bytes: JPG }])
  const { json, res } = await admin.get('/api/admin/shops')
  expect(json.shops[0]).toMatchObject({ name: 'Ravi Xerox', city: 'Hyderabad', state: 'open', weekOrders: 1, storageBytes: JPG.length })
  expect(json.totals).toEqual({ shops: 1, ordersToday: 1, storageBytes: JPG.length })
  expect(res.body).not.toContain('a.jpg')
  expect((await shop.client.get('/api/admin/shops')).status).toBe(401)
  expect((await admin.get(`/api/shop/orders/${order.orderId}`)).status).toBe(401)
})

test('paused, suspended and restored shops', async () => {
  const shop = await newShop(built.app, 'Pause Me')
  const page = async () => (await new Client(built.app).get(`/api/public/shops/${shop.slug}`)).json.state
  const order = async () => (await startOrder(built.app, shop.slug, [{ name: 'a.jpg', bytes: JPG }])).json.error
  await shop.client.call('PATCH', '/api/shop/settings', { paused: true })
  expect([await page(), await order()]).toEqual(['paused', 'shop_paused'])

  const id = (await admin.get('/api/admin/shops')).json.shops.find((s: any) => s.name === 'Pause Me').id
  const suspend = (suspended: boolean) => admin.post(`/api/admin/shops/${id}/suspended`, { suspended })
  await suspend(true)
  expect([await page(), await order()]).toEqual(['suspended', 'shop_unavailable'])
  for (const url of ['/api/shop/orders', '/api/shop/events', '/api/shop/poster.pdf']) {
    expect((await shop.client.get(url)).json.error, url).toBe('suspended')
  }
  expect((await shop.client.call('PATCH', '/api/shop/settings', { paused: false })).json.error).toBe('suspended')
  expect((await shop.client.get('/api/shop/me')).json.suspended).toBe(true)
  await suspend(false)
  expect(await page()).toBe('paused') // as the owner left it
  expect((await shop.client.get('/api/shop/orders')).status).toBe(200)
})

test('admin can hand a reset link to a shop', async () => {
  const shop = await newShop(built.app, 'Phone Shop')
  const id = (await admin.get('/api/admin/shops')).json.shops.find((s: any) => s.name === 'Phone Shop').id
  const { link } = (await admin.post(`/api/admin/shops/${id}/reset-link`)).json
  expect((await shop.client.post('/api/shop/reset', { token: link.split('#')[1], password: 'brand new pass' })).status).toBe(200)
})

test('the live address is the default, and local settings can replace it', () => {
  const { APP_ORIGIN, ...unset } = testEnv
  expect(loadConfig(unset).APP_ORIGIN).toBe('https://scanprint.rokosolutions.in')
  expect(loadConfig(testEnv).APP_ORIGIN).toBe(APP_ORIGIN)
})

test('production refuses unsafe settings', () => {
  const prod = { ...testEnv, NODE_ENV: 'production', APP_ORIGIN: 'https://p.example', S3_ENDPOINT: 'https://x.r2.cloudflarestorage.com' }
  expect(() => loadConfig(prod)).not.toThrow()
  expect(() => loadConfig({ ...prod, SCANNER: 'stub' })).toThrow(/clamav/)
  expect(loadConfig({ ...prod, SCANNER: 'off' }).SCANNER).toBe('off')
  expect(() => loadConfig({ ...prod, APP_ORIGIN: 'http://p.example' })).toThrow(/https/)
})
