import { randomUUID } from 'node:crypto'
import { loadConfig } from '../config.js'
import { Db } from '../db.js'
import { VideoTools } from '../probe.js'
import { Storage } from '../storage.js'

// Tries each service the way the app uses it. Prints no keys or links.
const cfg = loadConfig()
const db = new Db(cfg.DATABASE_URL)
const storage = new Storage(cfg)
const key = `setup-check/${randomUUID()}`
const body = Buffer.from('Signage setup check')
let failed = 0
async function check(name: string, hint: string, fn: () => Promise<unknown>) {
  try {
    await fn()
    console.log(`OK    ${name}`)
  } catch (err) {
    failed++
    console.log(`FAIL  ${name}: ${(err as Error).message.slice(0, 200)}\n      ${hint}`)
  }
}
const expect = (ok: boolean, message: string) => {
  if (!ok) throw new Error(message)
}

await check('Database', 'See DATABASE_URL.', () => db.system.query('SELECT count(*) FROM agents'))
await check('File storage: upload in parts', 'Check the address, bucket and keys. The key needs Object Read & Write.', async () => {
  const uploadId = await storage.startUpload(key)
  const url = await storage.partUrl(key, uploadId, { number: 1, sizeBytes: body.length })
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) })
  expect(res.ok, `storage answered ${res.status}`)
  expect((await storage.finishUpload(key, uploadId, body.length)) === 'done', 'the parts were not joined')
})
await check('File storage: download link', 'As above.', async () => {
  const res = await fetch(await storage.downloadUrl(key, 'text/plain'))
  expect(res.ok && Buffer.from(await res.arrayBuffer()).equals(body), `storage answered ${res.status}`)
})
await check('File storage: private', 'Turn off public access for the bucket.', async () => {
  const res = await fetch(`${cfg.S3_ENDPOINT.replace(/\/$/, '')}/${cfg.S3_BUCKET}/${key}`)
  expect(!res.ok, 'the file opened without a signature')
})
await check('File storage: delete', 'The key needs Object Read & Write.', async () => {
  await storage.delete([key])
  expect((await storage.size(key)) === null, 'the test file is still there')
})
await check('File storage: CORS', `Add the CORS policy from README.md to the bucket, for ${cfg.APP_ORIGIN}.`, async () => {
  for (const method of ['PUT', 'GET']) {
    const res = await fetch(`${cfg.S3_ENDPOINT.replace(/\/$/, '')}/${cfg.S3_BUCKET}/${key}`, {
      method: 'OPTIONS',
      headers: { origin: cfg.APP_ORIGIN, 'access-control-request-method': method },
    })
    const origin = res.headers.get('access-control-allow-origin')
    expect(res.ok && (origin === cfg.APP_ORIGIN || origin === '*'), `browsers may not ${method} files`)
  }
})
await check('Video tools', 'Install them: apt-get install -y ffmpeg', () => new VideoTools(cfg).check())
await db.close()
console.log(failed ? `\n${failed} problem(s) to fix` : '\nEverything is ready')
process.exitCode = failed ? 1 : 0
