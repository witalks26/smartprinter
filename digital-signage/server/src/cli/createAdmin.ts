import { createInterface } from 'node:readline/promises'
import { z } from 'zod'
import { hashPassword } from '../auth.js'
import { loadConfig } from '../config.js'
import { Db } from '../db.js'

// npm run admin:create -- you@example.com   (asks for the password, or reads ADMIN_PASSWORD)
const email = z.email().parse(process.argv[2]?.trim().toLowerCase())
let password = process.env.ADMIN_PASSWORD
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  password = await rl.question('Password (12+ characters, shown while typing): ')
  rl.close()
}
if (password.length < 12) throw new Error('Use at least 12 characters')
const db = new Db(loadConfig().DATABASE_URL)
await db.system.query(
  `INSERT INTO platform_admins (email, password_hash) VALUES ($1, $2)
   ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash`,
  [email, await hashPassword(password)],
)
await db.system.query('DELETE FROM sessions WHERE admin_id = (SELECT id FROM platform_admins WHERE email = $1)', [email])
await db.close()
console.log(`platform admin ready: ${email}`)
