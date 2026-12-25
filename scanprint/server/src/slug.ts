import { randomBytes } from 'node:crypto'
import type { Sql } from './db.js'

export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Names with no Latin letters or digits (for example in Telugu) give an empty string. */
export const slugify = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '')

/** Call inside a transaction that holds this lock: a slug must differ from current and previous slugs. */
export const lockSlugs = (sql: Sql) => sql.query('SELECT pg_advisory_xact_lock(727002)')

export async function slugTaken(sql: Sql, slug: string) {
  const { rowCount } = await sql.query('SELECT 1 FROM shops WHERE slug = $1 OR previous_slug = $1', [slug])
  return rowCount! > 0
}

export async function freeSlug(sql: Sql, name: string) {
  const random = () => randomBytes(3).toString('hex')
  const base = slugify(name) || `shop-${random()}`
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`
    if (!(await slugTaken(sql, slug))) return slug
  }
  return `${base}-${random()}`
}
