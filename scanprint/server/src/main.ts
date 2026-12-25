import { buildApp } from './app.js'
import { runCleanup } from './cleanup.js'
import { loadConfig } from './config.js'
import { migrate } from './db.js'
import { limits } from './limits.js'

const cfg = loadConfig()
const { app, ctx } = await buildApp(cfg)
await migrate(ctx.db, (line) => app.log.info(line))
await ctx.storage.check().catch((err) => app.log.error({ err: err.message }, 'file storage is not reachable'))
if (cfg.SCANNER === 'off') app.log.warn('virus scanning is off')
if (cfg.SCANNER === 'stub') app.log.warn('virus scanning is a development stub')
await app.listen({ port: cfg.PORT, host: cfg.HOST })

let busy = false
const jobs = async () => {
  if (busy) return
  busy = true
  try {
    await ctx.checker.retryStuck()
    await runCleanup(ctx.db, ctx.storage, app.log)
  } catch (err) {
    app.log.error({ err: (err as Error).message }, 'scheduled job failed, will retry')
  } finally {
    busy = false
  }
}
void jobs()
const timer = setInterval(jobs, limits.cleanupEverySeconds * 1000)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(timer)
    app.close().then(() => process.exit(0), () => process.exit(1))
  })
}
