import { randomUUID } from 'node:crypto'
import { loadConfig } from '../config.js'
import { Db } from '../db.js'
import { createScanner } from '../scanner.js'
import { Storage } from '../storage.js'

// Tries each service the way the app uses it. Prints no keys or links.
const cfg = loadConfig()
const db = new Db(cfg.DATABASE_URL)
const storage = new Storage(cfg)
const key = `setup-check/${randomUUID()}`
const body = Buffer.from('ScanPrint setup check')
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

await check('Database', 'See DATABASE_URL.', () => db.system.query('SELECT count(*) FROM shops'))
await check('File storage: upload link', 'Check the address, bucket and keys. The key needs Object Read & Write.', async () => {
  const url = await storage.uploadUrl(key, 'text/plain', body.length)
  const res = await fetch(url, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: new Uint8Array(body) })
  expect(res.ok, `storage answered ${res.status}`)
})
await check('File storage: download link', 'As above.', async () => {
  const res = await fetch(await storage.downloadUrl(key, { name: 'check.txt', mimeType: 'text/plain', inline: false }))
  expect(res.ok && Buffer.from(await res.arrayBuffer()).equals(body), `storage answered ${res.status}`)
})
await check('File storage: private', 'Turn off public access for the bucket.', async () => {
  const res = await fetch(`${cfg.S3_ENDPOINT.replace(/\/$/, '')}/${cfg.S3_BUCKET}/${key}`)
  expect(!res.ok, 'the file opened without a signature')
})
await check('File storage: delete', 'The key needs Object Read & Write.', async () => {
  await storage.deletePrefix(key)
  expect((await storage.list(key)).length === 0, 'the test file is still there')
})
await check('File storage: CORS', `Add the CORS policy from README.md to the bucket, for ${cfg.APP_ORIGIN}.`, async () => {
  for (const method of ['PUT', 'GET']) {
    const res = await fetch(`${cfg.S3_ENDPOINT.replace(/\/$/, '')}/${cfg.S3_BUCKET}/${key}`, {
      method: 'OPTIONS',
      headers: { origin: cfg.APP_ORIGIN, 'access-control-request-method': method, ...(method === 'PUT' && { 'access-control-request-headers': 'content-type' }) },
    })
    const origin = res.headers.get('access-control-allow-origin')
    expect(res.ok && (origin === cfg.APP_ORIGIN || origin === '*'), `browsers may not ${method} files`)
  }
})
if (cfg.SCANNER === 'off') console.log('OFF   Virus scanner: files are not checked for viruses')
else await check('Virus scanner', 'See: journalctl -u clamav-daemon -n 30', async () => {
  const scan = createScanner(cfg)
  expect((await scan(body)) === 'clean', 'a harmless file was refused')
  // Joined at run time so this program is not itself mistaken for the test virus.
  const eicar = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('')
  expect((await scan(Buffer.from(eicar))) === 'infected', 'the test virus was not caught')
})
await db.close()
console.log(failed ? `\n${failed} problem(s) to fix` : '\nEverything is ready')
process.exitCode = failed ? 1 : 0
