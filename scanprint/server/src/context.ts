import type { Checker } from './checker.js'
import type { Config } from './config.js'
import type { Db } from './db.js'
import type { Live } from './live.js'
import type { Mailer } from './mail.js'
import type { Storage } from './storage.js'

export interface Context {
  cfg: Config
  db: Db
  storage: Storage
  checker: Checker
  live: Live
  mailer: Mailer
}
