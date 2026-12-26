import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

export type Sql = Pick<pg.PoolClient, 'query'>

// Counts and byte sizes stay far below 2^53, so plain numbers are safe.
pg.types.setTypeParser(pg.types.builtins.INT8, Number)
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v)

export class Db {
  readonly pool: pg.Pool
  constructor(readonly url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 15 })
    // A dropped idle connection is replaced by the pool; without a listener it would crash the server.
    this.pool.on('error', () => {})
  }

  /** Owner-role access, not limited to one agent. Keep to lookups, jobs and the platform admin. */
  get system(): Sql {
    return this.pool
  }

  async tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await fn(client)
      await client.query('COMMIT')
      client.release()
      return result
    } catch (err) {
      // If even the rollback fails the connection is unusable: drop it instead of pooling it.
      await client.query('ROLLBACK').then(() => client.release(), () => client.release(true))
      throw err
    }
  }

  /** Runs as the restricted role. Row-level security hides every other agent's rows. */
  forAgent<T>(agentId: string, fn: (sql: Sql) => Promise<T>): Promise<T> {
    return this.tx(async (sql) => {
      await sql.query('SET LOCAL ROLE signage_tenant')
      await sql.query("SELECT set_config('app.agent_id', $1, true)", [agentId])
      return fn(sql)
    })
  }

  close() {
    return this.pool.end()
  }
}

export async function migrate(db: Db, log: (line: string) => void = () => {}) {
  const dir = new URL('../migrations/', import.meta.url)
  await db.tx(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(731001)')
    await sql.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, at timestamptz DEFAULT now())')
    const done = new Set((await sql.query('SELECT name FROM migrations')).rows.map((r) => r.name))
    for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue
      await sql.query(await readFile(new URL(name, dir), 'utf8'))
      await sql.query('INSERT INTO migrations (name) VALUES ($1)', [name])
      log(`applied ${name}`)
    }
  })
}

/** True for "this value is already used" on a UNIQUE column. */
export const isDuplicate = (err: unknown) => (err as { code?: string }).code === '23505'
