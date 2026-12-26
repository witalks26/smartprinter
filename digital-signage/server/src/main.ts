import { buildApp } from './app.js'
import { runCleanup } from './cleanup.js'
import { loadConfig } from './config.js'
import { migrate } from './db.js'
import { limits } from './limits.js'
import { VideoTools } from './probe.js'

const cfg = loadConfig()
const { app, ctx } = await buildApp(cfg)
await migrate(ctx.db, (line) => app.log.info(line))
await ctx.storage.check().catch((err) => app.log.error({ err: err.message }, 'file storage is not reachable'))
await new VideoTools(cfg).check().catch((err) => app.log.error({ err: err.message }, 'ffprobe or ffmpeg is missing: videos stay "Checking"'))
await app.listen({ port: cfg.PORT, host: cfg.HOST })

let busy = false
const jobs = async () => {
  if (busy) return
  busy = true
  // Each on its own, so an outage in one does not hold up the others.
  for (const job of [() => ctx.runDates.catchUp(), () => ctx.checker.retryStuck(), () => runCleanup(ctx.db, ctx.storage, app.log)]) {
    await job().catch((err: Error) => app.log.error({ err: err.message }, 'scheduled job failed, will retry'))
  }
  busy = false
}
void jobs()
const timer = setInterval(jobs, limits.jobsEverySeconds * 1000)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(timer)
    app.close().then(() => process.exit(0), () => process.exit(1))
  })
}
