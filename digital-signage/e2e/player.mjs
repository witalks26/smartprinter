/**
 * The Phase 2 acceptance tests: the real player app on an Android emulator or a TV box reached with adb,
 * against the local server. All traffic of the box goes through this script, so it can cut the internet,
 * slow it down, and read what the box reports. player/README.md says how to run it.
 *
 *   node e2e/player.mjs            all steps
 *   node e2e/player.mjs --short    only pairing, the turned picture, the restart and unpairing
 *   node e2e/player.mjs --no-boot  without the restart of the box, which is slow on an emulator
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
process.loadEnvFile(join(root, '.env'))
if (process.env.NODE_ENV === 'production') throw new Error('Not against production: this creates accounts')
const ORIGIN = process.env.APP_ORIGIN
const APP = 'com.rokosolutions.signage'
const out = join(root, 'e2e/output/')
mkdirSync(out, { recursive: true })
const ADB = process.env.ADB ?? 'adb'
const adb = (...args) => execFileSync(ADB, args, { maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] })
const shell = (command) => adb('shell', command).toString().trim()
const quiet = (fn) => { try { return fn() } catch { return '' } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const check = (ok, what) => { if (!ok) throw new Error(what) }
async function until(what, seconds, fn) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > end) throw new Error(`Waited ${seconds} s for: ${what}`)
    await sleep(700)
  }
}
let failed = 0
const short = process.argv.includes('--short')
async function test(name, fn) {
  if (short && !/pairs|upright|power cut|Unpaired/.test(name)) return
  if (failed) return console.log(`SKIP  ${name}`)
  const t = Date.now()
  try { await fn(); console.log(`PASS  ${name} (${Math.round((Date.now() - t) / 1000)} s)`) } catch (err) {
    failed++
    console.log(`FAIL  ${name}\n      ${err.message}`)
    quiet(() => shot('player-failed'))
    console.log(quiet(() => adb('logcat', '-d', '-t', '60', '-s', 'Signage:*', 'AndroidRuntime:E').toString()))
  }
}

// --- the internet of the box ---
const net = { online: true, bytesPerSecond: 0, sockets: new Set(), plays: [], beats: [], downloads: [] }
function goOffline() { net.online = false; for (const s of net.sockets) s.destroy() }
function proxy(target) {
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const up = http.request(target + req.url, { method: req.method, headers: req.headers }, async (answer) => {
        if (answer.statusCode === 200 && req.url.endsWith('/plays')) net.plays.push(...JSON.parse(body).plays)
        if (answer.statusCode === 200 && req.url.endsWith('/heartbeat')) net.beats.push(JSON.parse(body))
        if (req.url.includes('.mp4') || target.endsWith(':9000')) net.downloads.push({ range: req.headers.range, status: answer.statusCode })
        res.writeHead(answer.statusCode, answer.headers)
        try {
          for await (const c of answer) {
            res.write(c)
            if (net.bytesPerSecond) await sleep((c.length / net.bytesPerSecond) * 1000)
          }
          res.end()
        } catch { res.destroy() }
      })
      up.on('error', () => res.destroy())
      up.end(body)
    })
  })
  server.on('connection', (s) => {
    if (!net.online) return s.destroy()
    net.sockets.add(s); s.on('close', () => net.sockets.delete(s)); s.on('error', () => {})
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)))
}
const ports = { app: await proxy(ORIGIN), storage: await proxy('http://127.0.0.1:9000') }
const connect = () => { adb('reverse', 'tcp:3000', `tcp:${ports.app}`); adb('reverse', 'tcp:9000', `tcp:${ports.storage}`) }

// --- the panel ---
const session = { cookies: {}, csrf: '' }
async function panel(method, path, body) {
  const res = await fetch(ORIGIN + path, {
    method, body: body && JSON.stringify(body),
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrf, cookie: Object.entries(session.cookies).map(([k, v]) => `${k}=${v}`).join('; '), ...(body && { 'content-type': 'application/json' }) },
  })
  for (const c of res.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c); session.cookies[k] = v }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`), { status: res.status })
  return json
}
const login = { contact: 'player-e2e@example.com', password: 'correct horse battery' }
await panel('POST', '/api/auth/login', login)
  .catch(() => panel('POST', '/api/auth/signup', { businessName: 'Player test', city: 'Hyderabad', ownerName: 'Tester', ...login }))
session.csrf = (await panel('GET', '/api/auth/me')).csrf
for (const s of (await panel('GET', '/api/screens')).screens) await panel('DELETE', `/api/screens/${s.id}`)
for (const v of (await panel('GET', '/api/videos')).videos) await panel('DELETE', `/api/videos/${v.id}`)

/** One plain colour per video, so a screenshot shows which one is playing. */
const COLOURS = { red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255], yellow: [255, 255, 0], white: [255, 255, 255] }
const ids = {}
async function upload(colour, seconds, { size = '640x360', extra = [], ...details } = {}) {
  const path = join(out, `${colour}.mp4`)
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${colour}:s=${size}:r=25:d=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...extra, path], { stdio: 'ignore' })
  const bytes = readFileSync(path)
  const video = await panel('POST', '/api/videos/upload', { title: colour, advertiserName: 'Test', runFrom: null, runUntil: null, fileName: `${colour}.mp4`, sizeBytes: bytes.length, ...details })
  for (const p of video.parts) {
    const from = (p.number - 1) * video.partBytes
    const res = await fetch(p.url, { method: 'PUT', body: bytes.subarray(from, from + video.partBytes) })
    check(res.ok, `upload part: ${res.status}`)
  }
  await panel('POST', `/api/videos/${video.id}/complete`)
  await until(`${colour} is checked`, 30, async () => (await panel('GET', '/api/videos')).videos.find((v) => v.id === video.id)?.status === 'ready')
  ids[colour] = video.id
}
const nameOf = (id) => Object.keys(ids).find((k) => ids[k] === id)

// --- the picture ---
const shot = (name) => writeFileSync(join(out, `${name}.png`), adb('exec-out', 'screencap', '-p'))
/** The colour in the middle of the picture, or null while it is something else. */
function colour(raw = quiet(() => adb('exec-out', 'screencap'))) {
  if (!raw.length) return null
  const [w, h] = [raw.readUInt32LE(0), raw.readUInt32LE(4)]
  const at = raw.length - w * h * 4 + (Math.floor(h / 2) * w + Math.floor(w / 2)) * 4
  return Object.keys(COLOURS).find((k) => COLOURS[k].every((v, i) => Math.abs(v - raw[at + i]) < 40)) ?? (raw[at] + raw[at + 1] + raw[at + 2] < 20 ? 'black' : null)
}
/** Watches until [wanted] have followed each other, and fails on any other colour. */
async function follows(wanted, seconds = 150) {
  const seen = []
  await until(`${wanted.join(' → ')} (saw ${seen})`, seconds, () => {
    const now = colour()
    if (now && now !== seen.at(-1)) seen.push(now)
    return seen.join().includes(wanted.join())
  }).catch((e) => { throw new Error(`${e.message}; saw ${seen.join(' → ')}`) })
  check(!seen.slice(seen.indexOf(wanted[0])).includes('black'), `a black picture between videos: ${seen.join(' → ')}`)
  return seen
}
const texts = () => { shell('uiautomator dump /sdcard/ui.xml'); return shell('cat /sdcard/ui.xml') }
const pid = () => quiet(() => shell(`pidof ${APP}`)) || quiet(() => shell('ps')).split('\n').find((l) => l.trim().endsWith(` ${APP}`))?.trim().split(/\s+/)[1]
/** A release build only shows its files to root, which an emulator has. */
const files = () => (quiet(() => shell(`run-as ${APP} ls -l files/videos`)) || shell(`ls -l /data/data/${APP}/files/videos`)).split('\n').filter((l) => /\.(mp4|part)/.test(l))
const press = (...keys) => shell(`input keyevent ${keys.join(' ')}`)

// --- the tests ---
const { area } = await panel('POST', '/api/areas', { name: `Ameerpet ${Date.now()}` })
const { screen } = await panel('POST', '/api/screens', { areaId: area.id, name: 'Metro pillar 12' })
const seeScreen = async () => (await panel('GET', `/api/screens/${screen.id}`)).screen
const playlist = (...names) => panel('PUT', `/api/screens/${screen.id}/playlist`, { videoIds: names.map((n) => ids[n]) })
await upload('red', 6); await upload('green', 6, { size: '360x640' }); await upload('blue', 7)
await playlist('red', 'green', 'blue')
quiet(() => shell(`pm clear ${APP}`))
quiet(() => adb('logcat', '-c'))
quiet(() => adb('root')); await sleep(2000); adb('wait-for-device')
connect()
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

await test('A new box pairs with a TV remote and plays its 3 videos in order', async () => {
  shell(`am start -n ${APP}/.PlayerActivity`)
  await until('the pairing screen', 40, () => texts().includes('Enter pairing code'))
  shell('input text ABCDEF')
  await until('the wrong code is refused', 20, () => texts().includes('does not work'))
  press('DPAD_DOWN') // the first key press leaves touch mode, and may only show where the remote is
  await until('a key is chosen', 10, () => /focused="true"/.test(texts()))
  // Walks the keypad the way a person does.
  let [row, column] = (() => { const t = /text="(.)"[^>]*focused="true"/.exec(texts())[1]; const i = LETTERS.indexOf(t); return [Math.floor(i / 7), i % 7] })()
  shot('player-pairing')
  for (const letter of screen.pairingCode) {
    const i = LETTERS.indexOf(letter), to = [Math.floor(i / 7), i % 7]
    const keys = []
    const side = to[1] > column ? 'DPAD_RIGHT' : 'DPAD_LEFT'
    if (row === 4 && to[0] < 4) keys.push(...Array(row - to[0]).fill('DPAD_UP')) // the last row is short, so leave it first
    keys.push(...Array(Math.abs(to[1] - column)).fill(side))
    if (!(row === 4 && to[0] < 4)) keys.push(...Array(Math.abs(to[0] - row)).fill(to[0] > row ? 'DPAD_DOWN' : 'DPAD_UP'))
    press(...keys, 'DPAD_CENTER')
    ;[row, column] = to
  }
  await until('the panel shows it online', 60, async () => (await seeScreen()).status === 'online')
  await follows(['red', 'green', 'blue', 'red'])
  shot('player-playing')
})

await test('A 4th video arrives while playing and joins after the last one, without a restart', async () => {
  const before = pid()
  await upload('yellow', 6)
  await playlist('red', 'green', 'blue', 'yellow')
  await follows(['blue', 'yellow', 'red'])
  check(before === pid(), 'the app restarted')
  check(files().length === 4, `files: ${files()}`)
})

await test('A download that is cut half way goes on from there, and the old list keeps playing', async () => {
  // Random noise, so the file is large.
  await upload('white', 5, { size: '1280x720', extra: ['-vf', 'drawbox=0:0:iw:ih/4:black:fill,noise=alls=60:allf=t:all_seed=5,drawbox=0:ih/4:iw:ih*3/4:white:fill', '-b:v', '20M', '-maxrate', '20M', '-bufsize', '20M'] })
  net.bytesPerSecond = 150_000; net.downloads = []
  await playlist('red', 'white')
  await until('part of the video', 90, () => files().some((f) => f.includes('.part') && Number(/(\d+) \d{4}-/.exec(f)[1]) > 300_000))
  goOffline()
  await follows(['green', 'blue', 'yellow'])
  net.online = true; net.bytesPerSecond = 0
  await follows(['red', 'white', 'red'])
  const again = net.downloads.find((d) => /bytes=[1-9]/.test(d.range ?? ''))
  check(again?.status === 206, `no resumed download: ${JSON.stringify(net.downloads)}`)
  await until('unused videos are deleted', 80, () => files().length === 2)
})

await test('Without internet it keeps playing; the change and the plays follow later, each play once', async () => {
  await until('the plays so far are sent', 90, () => net.plays.length > 5)
  goOffline()
  const cut = Date.now()
  await playlist('blue', 'green')
  await follows(['red', 'white', 'red', 'white'])
  await sleep(Math.max(0, cut + 65_000 - Date.now()))
  check((await seeScreen()).id === screen.id && ['red', 'white'].includes(colour()), 'it stopped playing')
  const back = Date.now()
  net.online = true
  await follows(['blue', 'green'])
  const offline = await until('the offline plays', 90, () => { const p = net.plays.filter((x) => Date.parse(x.started_at) > cut && Date.parse(x.started_at) < back - 12_000); return p.length > 5 && p })
  check(offline.every((p) => ['red', 'white'].includes(nameOf(p.video_id))), 'wrong videos')
})

await test('The videos follow each other without a gap', () => {
  const plays = net.plays.map((p) => ({ at: Date.parse(p.started_at), s: p.duration_sec, name: nameOf(p.video_id) })).sort((a, b) => a.at - b.at)
  const gaps = plays.slice(1).map((p, i) => Math.round(p.at - plays[i].at - plays[i].s * 1000))
  console.log(`      ${plays.length} plays; time between the end of one and the start of the next, in ms: ${gaps.join(' ')}`)
  const sorted = [...gaps].sort((a, b) => a - b)
  // An emulator without a video chip plays slower than real time, so there these times say nothing about gaps.
  if (shell('getprop ro.kernel.qemu') === '1') console.log('      this is an emulator: check these times on a real box')
  else check(sorted[Math.floor(sorted.length / 2)] < 500, 'too long')
  check(new Set(net.plays.map((p) => p.started_at)).size === net.plays.length, 'a play was sent twice')
})

await test('After a crash it starts again by itself and reports it', async () => {
  const before = pid()
  net.beats = []
  shell(`am start -n ${APP}/.PlayerActivity --ez crash true`)
  await until('a new process', 40, () => { const now = pid(); return now && now !== before })
  await follows(['blue', 'green'])
  await until('the panel knows', 80, () => net.beats.some((b) => b.last_error?.includes('restarted after a crash')))
  const second = pid()
  shell(`kill -9 ${second}`) // what Android does when memory runs out
  await until('a new process after a kill', 150, () => { const now = pid(); return now && now !== second })
  await follows(['blue', 'green'])
})

await test('The Back button opens a menu that is easy to use with the remote', async () => {
  press('BACK')
  await until('the menu', 15, () => texts().includes('Check for new videos now'))
  shot('player-menu')
  press('DPAD_CENTER')
  await until('the menu closes', 15, () => !texts().includes('Check for new videos now'))
})

if (short) await playlist('blue', 'green')
await test('A TV that hangs upright gets a turned picture', async () => {
  await panel('PATCH', `/api/screens/${screen.id}`, { orientation: 'portrait' })
  await until('the turned picture', 100, () => {
    const raw = adb('exec-out', 'screencap')
    const [w, h] = [raw.readUInt32LE(0), raw.readUInt32LE(4)]
    const at = (x, y) => { const i = raw.length - w * h * 4 + (Math.floor(y * h) * w + Math.floor(x * w)) * 4; return raw[i] + raw[i + 1] + raw[i + 2] }
    // The tall green video now fills the wide picture from side to side.
    return colour(raw) === 'green' && at(0.03, 0.5) > 60 && at(0.97, 0.5) > 60
  })
  shot('player-upright')
  await panel('PATCH', `/api/screens/${screen.id}`, { orientation: 'landscape' })
})

if (!process.argv.includes('--no-boot')) {
  await test('After a power cut it starts by itself, plays without internet, and corrects a wrong clock', async () => {
    await sleep(65_000) // the box has the newest list and has sent its plays
    net.plays = []
    const start = Date.now()
    adb('reboot') // also ends the connection to this computer, so the box is offline
    await sleep(5000)
    adb('wait-for-device')
    quiet(() => adb('root')); await sleep(2000); adb('wait-for-device')
    // Set when Android is up, because it sets the date itself while it starts.
    await until('Android is up', 400, () => quiet(() => shell('getprop sys.boot_completed')) === '1')
    shell('settings put global auto_time 0; date 010203042020')
    await until('it plays again by itself', 400, () => ['blue', 'green'].includes(colour()))
    const year = shell('date +%Y')
    await follows(['green', 'blue', 'green'])
    check(year === '2020', `the date could not be set, so this proves nothing: ${year}`)
    connect()
    const plays = await until('the plays', 120, () => net.plays.filter((p) => Date.parse(p.started_at) > start).length > 2 && net.plays)
    console.log(`      the box thinks it is ${year}; its plays are dated ${plays[0].started_at} to ${plays.at(-1).started_at}`)
    // Those of the last minute before the restart were not sent yet, so they come now too.
    const seconds = plays.map((p) => Math.round((Date.parse(p.started_at) - start) / 1000))
    console.log(`      seconds after the restart: ${seconds.join(' ')} (now ${Math.round((Date.now() - start) / 1000)})`)
    check(seconds.every((s) => s > -80 && s * 1000 < Date.now() - start + 1000), 'wrong times')
    check(seconds.filter((s) => s > 0).length > 2, 'no plays from after the restart')
    check(new Set(plays.map((p) => p.started_at)).size === plays.length, 'a play was sent twice')
  })
}

await test('Unpaired in the panel: the videos are deleted and the pairing screen comes back', async () => {
  await panel('POST', `/api/screens/${screen.id}/unpair`)
  await until('the pairing screen', 100, () => texts().includes('Enter pairing code'))
  check(files().length === 0, `files left: ${files()}`)
})
process.exit(failed ? 1 : 0)
