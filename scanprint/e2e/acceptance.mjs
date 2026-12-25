/**
 * The 13 acceptance tests of the brief, in a real browser against a running server.
 * Needs: the built app on APP_ORIGIN with its Postgres, storage and ClamAV, an admin account,
 * and `pdftoppm` (poppler) to photograph the poster. Run: npm run test:e2e
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import jsqr from 'jsqr'
import pg from 'pg'
import PDFDocument from 'pdfkit'
import { chromium, devices } from 'playwright'
import { PNG } from 'pngjs'

const root = new URL('..', import.meta.url).pathname
process.loadEnvFile(join(root, '.env'))
const { loadConfig } = await import('../server/dist/config.js')
const { Storage } = await import('../server/dist/storage.js')
const cfg = loadConfig()
if (cfg.NODE_ENV === 'production') throw new Error('Not against production: this changes order times in the database')
const ORIGIN = cfg.APP_ORIGIN
const ADMIN = { email: process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com', password: process.env.E2E_ADMIN_PASSWORD ?? 'admin password 1' }
const out = join(root, 'e2e/output/')
mkdirSync(out, { recursive: true })
const db = new pg.Pool({ connectionString: cfg.DATABASE_URL })
const storage = new Storage(cfg)
await db.query('TRUNCATE rate_limits')

const results = []
const check = (ok, what) => { if (!ok) throw new Error(what) }
async function test(n, name, fn) {
  try {
    const note = await fn()
    results.push([n, 'PASS', name, note ?? ''])
  } catch (err) {
    results.push([n, 'FAIL', name, err.message.split('\n').slice(0, 6).join(' | ')])
  }
  console.log(results.at(-1).join('  '))
}

const makePdf = (pages) => new Promise((resolve) => {
  const doc = new PDFDocument({ size: 'A4', autoFirstPage: false })
  const chunks = []
  doc.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks)))
  for (let i = 1; i <= pages; i++) doc.addPage().fontSize(60).text(`Page ${i}`).rect(72, 200, 300, 200).fill('#c33')
  doc.end()
})
const run = Date.now().toString(36)
const browser = await chromium.launch()
const jpg = await (async () => {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } })
  await page.setContent('<body style="margin:0;background:linear-gradient(45deg,#06c,#fc0)">')
  const shot = await page.screenshot({ type: 'jpeg' })
  await page.close()
  return shot
})()
const file = (name, buffer) => ({ name, mimeType: 'application/octet-stream', buffer })
const errors = []
const watch = (page, who) => {
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && errors.push(`${who}: ${m.text()}`))
}

async function signUp(shopName) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, permissions: ['notifications'], acceptDownloads: true })
  // Record sounds and pop-ups instead of trying to hear and see them.
  await context.addInitScript(() => {
    window.alerts = { sounds: 0, popups: [] }
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (...a) { if (this.context.state === 'running') window.alerts.sounds++; return start.apply(this, a) }
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' })
    ServiceWorkerRegistration.prototype.showNotification = async (title, o) => void window.alerts.popups.push(`${title}: ${o.body}`)
  })
  context.setDefaultTimeout(8000)
  const page = await context.newPage()
  watch(page, shopName)
  await page.goto(`${ORIGIN}/signup`)
  const contact = `${run}-${Math.random().toString(36).slice(2)}@example.com`
  for (const [label, value] of [['Shop name', shopName], ['Area', 'Ameerpet'], ['City', 'Hyderabad'], ['Your name', 'Suresh'], ['Email or mobile number', contact], ['Password', 'correct horse']]) {
    await page.getByLabel(label, { exact: true }).fill(value)
  }
  await page.getByRole('button', { name: 'Create shop' }).click()
  await page.getByRole('heading', { name: 'QR poster' }).waitFor()
  const url = await page.locator('main a').first().getAttribute('href')
  return { context, page, url, slug: url.split('/').pop(), name: shopName }
}

async function customer(url, device = devices['Pixel 5']) {
  const context = await browser.newContext({ ...device, defaultBrowserType: undefined })
  context.setDefaultTimeout(8000)
  const page = await context.newPage()
  watch(page, 'customer')
  await page.goto(url)
  return page
}
async function send(page, files, name = 'Ravi') {
  await page.getByLabel('Choose files').setInputFiles(files)
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: 'Send to shop' }).click()
}
const numberOn = async (page) => { await page.locator('.ticket').waitFor({ timeout: 30_000 }); return page.locator('.ticket').innerText() }
const orderRow = async (page) => (await db.query('SELECT * FROM orders WHERE status_token = $1', [page.url().split('/').pop()])).rows[0]

let shop, phone, number
await test(1, 'Sign-up, shop page, A4 poster whose QR opens the page', async () => {
  shop = await signUp(`Ravi Xerox ${run}`)
  await shop.page.screenshot({ path: `${out}poster-page.png` })
  const [download] = await Promise.all([shop.page.waitForEvent('download'), shop.page.getByText('Download A4 poster').click()])
  await download.saveAs(`${out}poster.pdf`)
  check(/\[0 0 595\.28 841\.89\]/.test(readFileSync(`${out}poster.pdf`, 'latin1')), 'poster is not A4')
  execFileSync('pdftoppm', ['-r', '110', '-png', '-singlefile', `${out}poster.pdf`, `${out}poster`])
  const image = PNG.sync.read(readFileSync(`${out}poster.png`))
  const qr = jsqr(new Uint8ClampedArray(image.data), image.width, image.height)
  check(qr?.data === shop.url, `QR says ${qr?.data}`)
  phone = await customer(qr.data)
  await phone.getByRole('heading', { name: shop.name }).waitFor()
})

await test(2, 'Customer sends a 3-page PDF and a JPG, gets a number and status page', async () => {
  await phone.screenshot({ path: `${out}upload.png`, fullPage: true })
  // The dashboard sits in a background tab before the order comes in (test 3).
  await shop.page.goto(`${ORIGIN}/dashboard`)
  await shop.page.getByText('No new orders').waitFor()
  await shop.page.mouse.click(600, 500)
  const other = await shop.context.newPage()
  await other.goto('about:blank')
  await other.bringToFront()
  check(!(await phone.locator('input[type=tel]').count()) && !/phone number \*/i.test(await phone.innerText('body')), 'asks for a phone number')
  await phone.getByLabel('Choose files').setInputFiles([file('notes.pdf', await makePdf(3)), file('photo.jpg', jpg)])
  await phone.getByRole('button', { name: 'One copy more' }).click()
  await phone.getByRole('radio', { name: 'Colour' }).check()
  await phone.getByRole('radio', { name: 'Double' }).check()
  await phone.getByRole('radio', { name: 'A4' }).check()
  await phone.getByLabel('Your name').fill('Ravi')
  await phone.getByLabel('Note (optional)').fill('staple it')
  await phone.getByRole('button', { name: 'Send to shop' }).click()
  number = await numberOn(phone)
  phone.sentAt = Date.now()
  check(/^[A-Z]+-\d+$/.test(number), `odd number ${number}`)
  await phone.getByText('Show this number at the counter.').waitFor()
  await phone.screenshot({ path: `${out}status.png`, fullPage: true })
  const o = await orderRow(phone)
  check(o.copies === 2 && o.colour === 'colour' && o.sides === 'double' && o.paper_size === 'A4' && o.customer_name === 'Ravi', JSON.stringify(o))
  // A returning customer finds the order again.
  const back = await phone.context().newPage()
  await back.goto(shop.url)
  await back.getByRole('link', { name: new RegExp(number) }).waitFor()
  await back.close()
})

await test(3, 'Dashboard shows it within 10 s with sound, pop-up and tab title; 4 pages', async () => {
  await shop.page.waitForFunction(() => window.alerts.popups.length > 0, null, { timeout: 10_000, polling: 100 })
  const seconds = (Date.now() - phone.sentAt) / 1000
  const alerts = await shop.page.evaluate(() => window.alerts)
  check(alerts.sounds > 0, 'no sound')
  check(alerts.popups.length === 1 && alerts.popups[0] === `New order ${number}: Ravi`, JSON.stringify(alerts))
  check((await shop.page.title()) === '(1) Orders', await shop.page.title())
  const row = shop.page.locator('.list li').first()
  check(/2 files, 4 pages · Colour · 2 copies · Double-sided · A4/.test(await row.innerText()), await row.innerText())
  return `after at most ${seconds.toFixed(1)} s`
})

await test(4, 'Preview both files; Approve, Printing, Done reach the customer without refresh', async () => {
  await shop.page.bringToFront()
  await shop.page.locator('.list li a').first().click()
  const frame = shop.page.frameLocator('iframe.preview')
  await frame.locator('canvas[data-drawn]').first().waitFor({ timeout: 15_000 })
  const red = () => shop.page.frames().find((f) => f.url().endsWith('/preview.html')).evaluate(() => {
    const c = document.querySelector('canvas')
    if (!c.width) return false
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    for (let i = 0; i < d.length; i += 4) if (d[i] > 180 && d[i + 1] < 90) return true
    return false
  })
  for (let i = 0; !(await red()); i++) { check(i < 50, 'PDF page stayed blank'); await shop.page.waitForTimeout(100) }
  check((await frame.locator('canvas').count()) === 3, 'not 3 pages')
  check((await shop.page.locator('iframe.preview').getAttribute('sandbox')) === 'allow-scripts', 'frame is not sandboxed')
  await shop.page.screenshot({ path: `${out}dashboard.png` })
  await shop.page.getByRole('button', { name: /^photo\.jpg/ }).click()
  await shop.page.waitForFunction(() => document.querySelector('img.preview')?.naturalWidth === 400)
  const [zip] = await Promise.all([shop.page.waitForEvent('download'), shop.page.getByRole('button', { name: 'Download all' }).click()])
  await zip.saveAs(`${out}all.zip`)
  check(/notes\.pdf[\s\S]*photo\.jpg/.test(execFileSync('python3', ['-I', '-m', 'zipfile', '-l', `${out}all.zip`]).toString()), 'zip is incomplete')
  let loads = 0
  phone.on('load', () => loads++)
  for (const [button, seen] of [['Approve', 'Approved'], ['Printing', 'Printing'], ['Done', 'Ready']]) {
    await shop.page.locator('.actions').getByRole('button', { name: button, exact: true }).click()
    await phone.locator('.steps [aria-current=step]', { hasText: seen }).waitFor({ timeout: 5000 })
  }
  check(loads === 0, 'status page reloaded')
})

let second
await test(5, 'Reject reason shows on the status page', async () => {
  second = await customer(shop.url)
  await send(second, [file('b.jpg', jpg)], 'Sita')
  const n = await numberOn(second)
  await shop.page.getByRole('link', { name: 'Orders' }).click()
  await shop.page.locator('.list li a', { hasText: n }).click()
  await shop.page.locator('.actions').getByRole('button', { name: 'Reject' }).click()
  await shop.page.getByRole('button', { name: "Can't print this type" }).click()
  await second.getByText("Can't print this type").waitFor({ timeout: 5000 })
  await second.screenshot({ path: `${out}rejected.png`, fullPage: true })
})

await test(6, 'Renamed .exe, 30 MB file and 11th file are refused', async () => {
  const page = await customer(shop.url)
  const pick = page.locator('.files input[type=file]')
  const big = `${out}big.pdf`
  writeFileSync(big, Buffer.alloc(30 * 1024 * 1024))
  await pick.setInputFiles(big)
  await page.getByText('“big.pdf” is over 25 MB').waitFor()
  await pick.setInputFiles(Array.from({ length: 11 }, (_, i) => file(`f${i}.jpg`, jpg)))
  await page.getByText('up to 10 files in one order').waitFor()
  check((await page.locator('.files li').count()) === 10, 'more than 10 files')
  const fresh = await customer(shop.url)
  await send(fresh, [file('setup.pdf', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(3000)])), file('ok.jpg', jpg)])
  await fresh.getByText('The contents do not match the file name').waitFor({ timeout: 20_000 })
  await fresh.screenshot({ path: `${out}refused.png`, fullPage: true })
  await fresh.getByRole('button', { name: 'Send the other files' }).click()
  await numberOn(fresh)
  await fresh.context().close()
  await page.context().close()
})

await test(7, 'EICAR test virus is caught, deleted and not downloadable', async () => {
  const page = await customer(shop.url)
  const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
  const doc = await makePdf(1)
  await send(page, [file('invoice.pdf', Buffer.concat([doc, Buffer.from(`\n%${eicar}\n`)]))])
  await page.getByText('A virus was found, so the file was deleted.').waitFor({ timeout: 20_000 })
  const { rows } = await db.query(`SELECT f.* FROM order_files f JOIN shops s ON s.id = f.shop_id WHERE s.slug = $1 AND fail_reason = 'virus'`, [shop.slug])
  check(rows.length === 1, 'not recorded')
  check((await storage.list(`${rows[0].shop_id}/${rows[0].order_id}/`)).length === 0, 'still in storage')
  const res = await shop.page.request.get(`${ORIGIN}/api/shop/orders/${rows[0].order_id}/files/${rows[0].id}/url`)
  check(res.status() === 404, `link given: ${res.status()}`)
  await page.context().close()
})

let shopB
await test(8, "Shop A cannot reach shop B's order, preview or download", async () => {
  shopB = await signUp(`Shop B ${run}`)
  const page = await customer(shopB.url)
  await send(page, [file('secret.jpg', jpg)], 'Private')
  await numberOn(page)
  const o = await orderRow(page)
  const f = (await db.query('SELECT id FROM order_files WHERE order_id = $1', [o.id])).rows[0]
  const base = `${ORIGIN}/api/shop/orders/${o.id}`
  const get = (p, url) => p.request.get(url).then((r) => r.status())
  check((await get(shopB.page, `${base}/files/${f.id}/url`)) === 200, 'owner should have access')
  for (const url of [base, `${base}/files/${f.id}/url`, `${base}/files/${f.id}/url?inline=1`]) check((await get(shop.page, url)) === 404, url)
  await shop.page.goto(`${ORIGIN}/dashboard/orders/${o.id}`)
  await shop.page.getByText('This is no longer available.').waitFor()
  check(!(await shop.page.innerText('body')).includes('Private'), 'name leaked')
  await page.context().close()
})

await test(9, 'Expired download link stops working', async () => {
  const o = await orderRow(phone)
  const f = (await db.query('SELECT * FROM order_files WHERE order_id = $1 ORDER BY position', [o.id])).rows[0]
  const { url } = await (await shop.page.request.get(`${ORIGIN}/api/shop/orders/${o.id}/files/${f.id}/url`)).json()
  check(new URL(url).searchParams.get('X-Amz-Expires') === '300', 'not 5 minutes')
  const short = await storage.downloadUrl(f.storage_key, { name: 'x.pdf', mimeType: 'application/pdf', inline: false }, 1)
  check((await fetch(short)).status === 200, 'link never worked')
  await new Promise((r) => setTimeout(r, 2500))
  check((await fetch(short)).status === 403, 'link still works')
  return 'links last 300 s; expiry shown with a 1-second link signed the same way'
})

await test(10, 'Retention of 1 hour: files gone, "Files deleted" shown, order stays', async () => {
  const o = await orderRow(phone)
  await shop.page.goto(`${ORIGIN}/dashboard/settings`)
  await shop.page.getByRole('radio', { name: '1 hour' }).check()
  await shop.page.getByRole('button', { name: 'Save', exact: true }).click()
  await shop.page.getByText('Saved').waitFor()
  check((await storage.list(`${o.shop_id}/${o.id}/`)).length === 2, 'files missing too early')
  await db.query("UPDATE orders SET finished_at = now() - interval '61 minutes' WHERE id = $1", [o.id])
  execFileSync('npm', ['run', '-s', 'cleanup'], { cwd: root })
  check((await storage.list(`${o.shop_id}/${o.id}/`)).length === 0, 'files still in storage')
  await shop.page.goto(`${ORIGIN}/dashboard`)
  await shop.page.getByRole('button', { name: /^Done/ }).click()
  const row = shop.page.locator('.list li', { hasText: number })
  await row.getByText('Files deleted').waitFor()
  check(/Ravi[\s\S]*4 pages/.test(await row.innerText()), await row.innerText())
  return 'the hour was simulated by moving the finish time'
})

let admin
await test(13, 'Platform admin sees the shop, suspends and restores it', async () => {
  const context = await browser.newContext({ viewport: { width: 1200, height: 760 } })
  admin = await context.newPage()
  watch(admin, 'admin')
  await admin.goto(`${ORIGIN}/admin`)
  await admin.getByLabel('Email').fill(ADMIN.email)
  await admin.getByLabel('Password').fill(ADMIN.password)
  await admin.getByRole('button', { name: 'Sign in' }).click()
  await admin.getByRole('link', { name: shop.name }).waitFor()
  await admin.screenshot({ path: `${out}admin.png` })
  await admin.getByRole('link', { name: shop.name }).click()
  await admin.getByRole('button', { name: 'Suspend shop' }).click()
  await admin.getByRole('dialog').getByRole('button', { name: 'Suspend shop' }).click()
  await admin.getByRole('button', { name: 'Restore shop' }).waitFor()
})

await test(11, 'Paused and suspended shops', async () => {
  // Suspended just now, by test 13.
  await shop.page.getByRole('heading', { name: 'Your shop is suspended' }).waitFor({ timeout: 15_000 })
  check((await shop.page.request.get(`${ORIGIN}/api/shop/orders`)).status() === 403, 'dashboard still answers')
  const page = await customer(shop.url)
  await page.getByText('This shop is not available').waitFor()
  await admin.getByRole('button', { name: 'Restore shop' }).click()
  await shop.page.getByRole('link', { name: 'Settings' }).click({ timeout: 25_000 })
  await shop.page.getByRole('switch').click()
  await shop.page.getByText('New orders are paused').waitFor()
  await page.reload()
  await page.getByText('Not taking orders right now').waitFor()
  check(!(await page.locator('input[type=file]').count()), 'form still shown')
  await shop.page.getByRole('button', { name: 'Take orders again' }).click()
  await page.context().close()
})

await test(12, 'Upload page on a slow small Android and at iPhone size', async () => {
  const notes = []
  for (const [name, device, slow] of [['slow Android', devices['Galaxy S5'], true], ['iPhone SE size', devices['iPhone SE'], false]]) {
    const context = await browser.newContext({ ...device, defaultBrowserType: undefined })
    context.setDefaultTimeout(8000)
  const page = await context.newPage()
    watch(page, name)
    if (slow) {
      const cdp = await context.newCDPSession(page)
      await cdp.send('Network.enable')
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 300, downloadThroughput: 50_000, uploadThroughput: 25_000 })
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    }
    const start = Date.now()
    await page.goto(shopB.url, { timeout: 30_000 })
    await page.getByText('Choose files').waitFor({ timeout: 30_000 })
    notes.push(`${name} form ready in ${((Date.now() - start) / 1000).toFixed(1)} s`)
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: scrolls sideways`)
    await send(page, [file('a.jpg', jpg)])
    await numberOn(page)
    await context.close()
  }
  return `${notes.join('; ')}. Emulated in Chromium: real Safari and real phones NOT tested`
})

if (errors.length) console.log('\nBrowser errors:\n' + [...new Set(errors)].join('\n'))
const failed = results.filter((r) => r[1] === 'FAIL').length
console.log(`\n${results.length - failed} of 13 passed`)
await browser.close()
await db.end()
process.exit(failed || errors.length ? 1 : 0)
