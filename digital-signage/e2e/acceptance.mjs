/**
 * The Phase 1 acceptance tests that need a browser, on a phone-sized screen against a running
 * server. The rest are in server/test. Needs: the built app on APP_ORIGIN with Postgres, storage
 * and ffmpeg, and an admin account. Run: npm run test:e2e
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, devices } from 'playwright'

const root = new URL('..', import.meta.url).pathname
process.loadEnvFile(join(root, '.env'))
if (process.env.NODE_ENV === 'production') throw new Error('Not against production: this creates accounts')
const ORIGIN = process.env.APP_ORIGIN
const ADMIN = { email: process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com', password: process.env.E2E_ADMIN_PASSWORD ?? 'admin password 1' }
const out = join(root, 'e2e/output/')
mkdirSync(out, { recursive: true })

const check = (ok, what) => { if (!ok) throw new Error(what) }
let failed = 0
async function test(name, fn) {
  if (failed) return console.log(`SKIP  ${name}`) // each step builds on the one before
  try {
    await fn()
    console.log(`PASS  ${name}`)
  } catch (err) {
    failed++
    console.log(`FAIL  ${name}\n      ${err.message.split('\n').slice(0, 8).join('\n      ')}\n      ${problems.join('\n      ')}`)
    await page.screenshot({ path: join(out, `failed-${failed}.png`), fullPage: true })
  }
}
const video = (name, source, codec = 'libx264', extra = []) => {
  const path = join(out, `${name}.mp4`)
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', source, '-c:v', codec, '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...extra, path], { stdio: 'ignore' })
  return path
}
// Noise, so that this one is larger than two upload parts.
const big = video('Gold loan mela', 'testsrc2=s=1920x1080:r=25:d=8,noise=alls=40:allf=t', 'libx264', ['-b:v', '24M'])
const second = video('School admissions', 'testsrc=s=1920x1080:r=25:d=6')
const third = video('Biryani offer', 'smptehdbars=s=1080x1920:r=25:d=7')
const hevc = video('hevc', 'color=s=1280x720:r=25:d=6', 'libx265')
const uhd = video('uhd', 'color=s=3840x2160:r=25:d=6')
const exe = join(out, 'setup.mp4')
writeFileSync(exe, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(90_000, 3)]))

const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM || undefined })
const context = await browser.newContext({ ...devices['Pixel 7'] })
const page = await context.newPage()
page.setDefaultTimeout(8000)
const problems = []
page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(m.text()) })
page.on('pageerror', (e) => problems.push(e.message))
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`), fullPage: true })
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const tab = (name) => page.getByRole('navigation').getByRole('link', { name }).click()
const box = (token, path, body) => fetch(`${ORIGIN}/api/player/${path}`, {
  method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
  headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }) },
}).then((r) => r.json())
const contact = `e2e-${Date.now().toString(36)}@example.com`
const codes = {}
let token

await test('An agent signs up and adds two areas with two screens each, each with its own code', async () => {
  await page.goto(`${ORIGIN}/signup`)
  await page.getByLabel('Business name').fill('City Screens')
  await page.getByLabel('City', { exact: true }).fill('Hyderabad')
  await page.getByLabel('Your name').fill('Asha')
  await page.getByLabel('Email or mobile number').fill(contact)
  await page.getByLabel('Password').fill('correct horse')
  await button('Create account').click()
  await page.getByRole('heading', { name: 'Screens' }).waitFor()
  await tab('Home')
  await page.getByText('0 of 3 steps done').waitFor()
  await shot('0-home-first')
  await page.getByRole('link', { name: 'Add screens' }).click()
  for (const area of ['Kukatpally', 'Miyapur']) {
    await button('Add area').click()
    await page.getByLabel('Area name').fill(area)
    await button('Add area', page.getByRole('dialog')).click()
    await page.getByRole('region', { name: area }).waitFor()
    for (const name of [`${area} bus stop`, `${area} metro`]) {
      await button('Add screen', page.getByRole('region', { name: area })).click()
      await page.getByLabel('Screen name').fill(name)
      await page.getByLabel('Location note').fill('Left side')
      await button('Add screen', page.getByRole('dialog')).click()
      await page.getByRole('heading', { name }).waitFor()
      codes[name] = (await page.locator('.code').getAttribute('aria-label')).replaceAll(' ', '')
      if (name === 'Miyapur metro') await shot('1-pairing-code')
      await tab('Screens')
      await page.getByRole('region', { name: area }).waitFor()
    }
  }
  check(new Set(Object.values(codes)).size === 4, 'codes repeat')
  await shot('2-screens')
})

const upload = async (path, fill = async () => {}) => {
  await tab('Videos')
  await button('Upload video').waitFor()
  await page.locator('input[type=file]').setInputFiles(path)
  await page.getByRole('dialog').waitFor()
  await fill()
  await button('Upload', page.getByRole('dialog')).click()
}
const card = (name) => page.locator('.library > li', { hasText: name })

await test('A video from a phone uploads with progress, then is ready with thumbnail and length', async () => {
  // Slow enough to see the progress, about 40 Mbit/s.
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: 5e6, uploadThroughput: 5e6 })
  await upload(big, async () => {
    await page.getByLabel('Advertiser').fill('Sri Sai Finance')
    await page.getByLabel('Until').fill('2099-12-31')
    await shot('3-upload-form')
  })
  await page.getByText(/Uploading [1-9]\d?%/).waitFor()
  await shot('4-uploading')
  await tab('Home') // the upload goes on while the agent looks at another page
  await tab('Videos')
  await page.getByText(/Uploading \d+%/).waitFor()
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await card('Gold loan mela').getByText('Ready').waitFor({ timeout: 60_000 })
  await card('Gold loan mela').getByText('0:08').waitFor()
  check(await card('Gold loan mela').locator('img').evaluate((img) => img.decode().then(() => img.naturalWidth > 0)), 'no thumbnail')
})

await test('HEVC, 4K and a renamed .exe are refused with a clear reason', async () => {
  const refused = []
  for (const [path, name, reason] of [[hevc, 'hevc', /uses HEVC/], [uhd, 'uhd', /is 3840 × 2160/], [exe, 'setup', /not an MP4 or MOV/]]) {
    await tab('Videos')
    await page.locator('input[type=file]').setInputFiles(path)
    // A browser that can read the video refuses it before the upload; otherwise the server does.
    const early = page.getByRole('alert').getByText(reason)
    await early.or(page.getByRole('dialog')).waitFor()
    if (await early.isVisible()) { console.log(`      ${name}: refused before the upload`); continue }
    await button('Upload', page.getByRole('dialog')).click()
    await card(name).getByText(reason).waitFor({ timeout: 30_000 })
    refused.push(name)
  }
  await shot('5-videos')
  for (const name of refused) {
    await button('Delete', card(name)).click()
    await button('Delete', page.getByRole('dialog')).click()
    await card(name).waitFor({ state: 'detached' })
  }
})

const titles = () => page.locator('.playlist li b:first-child').allTextContents()
await test('The agent builds a playlist, drags it into order, and applies it to the area', async () => {
  await upload(second)
  await card('School admissions').getByText('Ready').waitFor({ timeout: 30_000 })
  await upload(third)
  await card('Biryani offer').getByText('Ready').waitFor({ timeout: 30_000 })
  await tab('Screens')
  await page.getByRole('link', { name: /Kukatpally bus stop/ }).click()
  await button('Add videos').click()
  for (const title of ['Gold loan mela', 'School admissions', 'Biryani offer']) await page.getByRole('dialog').getByLabel(title).check()
  await button('Add 3 videos').click()
  await button('Save playlist').click()
  await page.getByText('Saved. The screen gets it').waitFor()

  // Drag the last video to the top by its handle.
  const from = await page.locator('.playlist li').nth(2).locator('.grip').boundingBox()
  const to = await page.locator('.playlist li').nth(0).locator('.grip').boundingBox()
  await page.mouse.move(from.x + 20, from.y + 20)
  await page.mouse.down()
  await page.mouse.move(to.x + 20, to.y + 5, { steps: 12 })
  await page.mouse.up()
  await shot('6-playlist')
  const order = ['Biryani offer', 'Gold loan mela', 'School admissions']
  check(JSON.stringify(await titles()) === JSON.stringify(order), `order is ${await titles()}`)
  await page.getByRole('button', { name: /^Move Biryani/ }).press('ArrowDown')
  await button('Undo changes').waitFor()
  await page.getByRole('button', { name: /^Move Biryani/ }).press('ArrowUp')
  await button('Apply to all screens in this area').click()
  await button('Apply to all', page.getByRole('dialog')).click()
  await page.getByText('Saved to 2 screens.').waitFor()

  token = (await box(null, 'pair', { code: codes['Kukatpally metro'], device_info: { model: 'E2E box' } })).device_token
  const list = await box(token, 'playlist')
  check(list.items.length === 3 && list.items[0].duration_sec > 6.5 && list.items[0].duration_sec < 7.5, 'the TV box got another list')
})

await test('The agent chooses screens straight from a video, a whole area at once', async () => {
  await tab('Videos')
  await button('Choose screens', card('Gold loan mela')).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('All screens in Miyapur').check()
  await sheet.getByLabel(/Miyapur metro/).uncheck()
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(out, '6b-choose-screens.png') })
  await button('Save', sheet).click()
  await card('Gold loan mela').getByRole('link', { name: 'Miyapur bus stop' }).waitFor()
  check(await card('Gold loan mela').getByRole('link').count() === 3, 'wrong screens')
})

await test('The screen shows Online, its plays are recorded, and unpairing cuts it off', async () => {
  const list = await box(token, 'playlist')
  await box(token, 'heartbeat', { now_playing_video_id: list.items[0].video_id, app_version: '0.1', free_storage_bytes: 6e9 })
  const now = Date.now()
  await box(token, 'plays', { plays: list.items.map((v, i) => ({ video_id: v.video_id, started_at: new Date(now - 1000 + i).toISOString(), duration_sec: v.duration_sec })) })
  await tab('Plays')
  await page.getByText('3 plays in total').waitFor()
  await shot('7-plays')
  await tab('Home')
  await page.getByText('Plays today').waitFor()
  await shot('8-home')
  await tab('Screens')
  await page.getByRole('link', { name: /Kukatpally metro/ }).click()
  await page.getByText('Online').waitFor()
  await page.locator('.facts').getByText('Biryani offer').waitFor()
  await shot('9-screen-online')
  await button('Unpair').click()
  await button('Unpair', page.getByRole('dialog')).click()
  await page.getByRole('heading', { name: 'Pairing code' }).waitFor()
  check((await box(token, 'playlist')).error === 'unpaired', 'the old token still works')
})

await test('An ad past its Until date is marked Ended and the box no longer gets it', async () => {
  token = (await box(null, 'pair', { code: codes['Kukatpally bus stop'] })).device_token
  await tab('Videos')
  await button('Edit', card('School admissions')).click()
  await page.getByLabel('Until').fill('2020-01-31')
  await button('Save', page.getByRole('dialog')).click()
  await card('School admissions').getByText('Ended').waitFor()
  check((await box(token, 'playlist')).items.length === 2, 'the ended ad is still sent')
})

await test('The platform admin suspends the agent: no sign-in, empty screens', async () => {
  const desk = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  await desk.goto(`${ORIGIN}/admin`)
  await desk.getByLabel('Email').fill(ADMIN.email)
  await desk.getByLabel('Password').fill(ADMIN.password)
  await button('Sign in', desk).click()
  await desk.getByRole('link', { name: 'City Screens' }).first().click()
  await desk.getByText(contact).waitFor()
  await desk.screenshot({ path: join(out, '10-admin.png'), fullPage: true })
  await button('Suspend', desk).click()
  await button('Suspend', desk.getByRole('dialog')).click()
  await button('Restore', desk).waitFor()
  check((await box(token, 'playlist')).items.length === 0, 'the screen still gets videos')
  await page.goto(`${ORIGIN}/`)
  await page.getByLabel('Email or mobile number').fill(contact)
  await page.getByLabel('Password').fill('correct horse')
  await button('Sign in').click()
  await page.getByText('This account is suspended').waitFor()
  await button('Restore', desk).click()
  await button('Suspend', desk).waitFor()
  await button('Sign in').click()
  await page.getByText('Plays today').waitFor()
})

await test('Pages fit a phone and a PC, and the browser reports no errors', async () => {
  for (const width of [360, 1200]) {
    await page.setViewportSize({ width, height: 800 })
    for (const name of ['Home', 'Screens', 'Videos', 'Plays', 'Settings']) {
      await tab(name)
      await page.waitForTimeout(300)
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      check(over <= 0, `${name} is ${over}px too wide at ${width}px`)
      if (name === 'Videos' || name === 'Screens') await shot(`11-${name}-${width}`)
    }
  }
  await tab('Screens')
  await page.getByRole('link', { name: /Kukatpally bus stop/ }).click()
  await page.locator('.playlist li').first().waitFor()
  await shot('12-screen-1200')
  check(!problems.length, problems.join('\n'))
})

await browser.close()
console.log(failed ? `\n${failed} failed` : '\nAll passed')
process.exitCode = failed ? 1 : 0
