import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { parseContact } from '../src/routes/shopAccount.js'
import { slugify } from '../src/slug.js'
import { Client, freshApp, newShop } from './helpers.js'

const mails: { to: string; text: string }[] = []
let built: Awaited<ReturnType<typeof freshApp>>
beforeAll(async () => {
  built = await freshApp({ mailer: { enabled: true, send: async (to, _s, text) => void mails.push({ to, text }) } })
})
afterAll(() => built.app.close())
const forgetLimits = () => built.ctx.db.system.query('TRUNCATE rate_limits')
beforeEach(forgetLimits)

test('contacts and slugs', () => {
  expect(parseContact(' 98765 43210')).toEqual({ phone: '+919876543210' })
  expect(parseContact('+91 98765-43210')).toEqual({ phone: '+919876543210' })
  expect(parseContact('Me@Example.com')).toEqual({ email: 'me@example.com' })
  for (const bad of ['12345', 'me@', 'hello']) expect(() => parseContact(bad)).toThrow()
  expect(slugify('Ravi Xerox & Prints!')).toBe('ravi-xerox-and-prints')
  expect(slugify('రవి')).toBe('')
})

test('sign-up gives a unique page, a cookie scripts cannot read, and never stores the password', async () => {
  const a = await newShop(built.app, 'Same Name')
  const b = await newShop(built.app, 'Same Name')
  expect([a.slug, b.slug]).toEqual(['same-name', 'same-name-2'])
  expect((await newShop(built.app, 'రవి జిరాక్స్')).slug).toMatch(/^shop-[0-9a-f]{6}$/)
  const dup = await new Client(built.app).post('/api/shop/signup', {
    shopName: 'X', area: 'X', city: 'X', ownerName: 'X', contact: a.contact, password: 'correct horse' })
  expect(dup.json.error).toBe('contact_taken')
  const login = await new Client(built.app).post('/api/shop/login', { contact: a.contact, password: 'correct horse' })
  expect(login.res.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Lax' })
  const { rows } = await built.ctx.db.system.query('SELECT password_hash FROM shops')
  for (const r of rows) expect(r.password_hash).toMatch(/^\$argon2id\$/)
})

test('changes need the right origin and the CSRF token', async () => {
  const { client } = await newShop(built.app)
  const send = (headers: Record<string, string>) => client.call('PATCH', '/api/shop/settings', { paused: true }, headers)
  expect((await send({ 'x-csrf-token': 'nope' })).json.error).toBe('bad_csrf')
  expect((await send({ origin: 'https://evil.example' })).json.error).toBe('bad_origin')
  expect((await send({})).status).toBe(200)
  expect((await client.get('/api/shop/me')).json.shop.paused).toBe(true)
})

test('the link can change once and the printed one keeps working', async () => {
  const { client, slug } = await newShop(built.app, 'Old Link')
  const other = await newShop(built.app, 'Other Shop')
  expect((await client.post('/api/shop/slug', { slug: other.slug })).json.error).toBe('slug_taken')
  expect((await client.post('/api/shop/slug', { slug: 'new-link' })).status).toBe(200)
  expect((await client.post('/api/shop/slug', { slug: 'third-link' })).json.error).toBe('slug_used')
  for (const s of [slug, 'new-link']) {
    expect((await client.get(`/api/public/shops/${s}`)).json).toMatchObject({ name: 'Old Link', slug: 'new-link' })
  }
  expect((await newShop(built.app, 'Old Link')).slug).toBe('old-link-2')
})

test('forgot password: one-time link, same answer for unknown accounts, signs out everywhere', async () => {
  const { client, contact } = await newShop(built.app)
  const known = await client.post('/api/shop/forgot', { contact })
  const unknown = await client.post('/api/shop/forgot', { contact: 'nobody@example.com' })
  expect(known.json).toEqual(unknown.json)
  expect(mails).toHaveLength(1)
  const token = /#(\S+)/.exec(mails[0]!.text)![1]
  expect((await client.post('/api/shop/reset', { token, password: 'new password 1' })).status).toBe(200)
  expect((await client.post('/api/shop/reset', { token, password: 'new password 2' })).json.error).toBe('bad_reset')
  expect((await client.get('/api/shop/me')).status).toBe(401)
  const login = (password: string) => new Client(built.app).post('/api/shop/login', { contact, password })
  expect((await login('correct horse')).status).toBe(401)
  expect((await login('new password 1')).status).toBe(200)
})

test('password guessing is slowed down', async () => {
  const guesser = new Client(built.app)
  const codes = []
  for (let i = 0; i < 31; i++) codes.push((await guesser.post('/api/shop/login', { contact: 'a@b.co', password: 'x' })).status)
  expect(codes.slice(0, 30).every((c) => c === 401)).toBe(true)
  expect(codes[30]).toBe(429)
})

test('poster is a one-page PDF, for Telugu names too', async () => {
  for (const name of ['Ravi Xerox', 'శ్రీ రవి జిరాక్స్ Xerox', '打印']) {
    const { client } = await newShop(built.app, name)
    const { res } = await client.get('/api/shop/poster.pdf')
    expect(res.headers['content-type']).toBe('application/pdf')
    expect(res.rawPayload.toString('latin1')).toMatch(/\/MediaBox \[0 0 595\.28 841\.89\]/)
    expect((await client.get('/api/shop/qr.png')).res.rawPayload.subarray(1, 4).toString()).toBe('PNG')
  }
})
