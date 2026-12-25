import { runCleanup } from '../cleanup.js'
import { loadConfig } from '../config.js'
import { Db } from '../db.js'
import { Storage } from '../storage.js'

// The server already runs this every few minutes. Use it for a manual run or an outside scheduler.
const cfg = loadConfig()
const db = new Db(cfg.DATABASE_URL)
const result = await runCleanup(db, new Storage(cfg), {
  info: () => {},
  error: (...args: unknown[]) => console.error(...args),
})
await db.close()
console.log(`orders cleaned: ${result.orders}, abandoned uploads removed: ${result.drafts}, failed: ${result.failed}`)
process.exitCode = result.failed ? 1 : 0
