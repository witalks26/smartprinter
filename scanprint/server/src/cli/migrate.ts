import { loadConfig } from '../config.js'
import { Db, migrate } from '../db.js'

const db = new Db(loadConfig().DATABASE_URL)
await migrate(db, console.log)
await db.close()
console.log('database is up to date')
