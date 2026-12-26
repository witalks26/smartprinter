import type { Db } from './db.js'
import { bumpScreens } from './playlists.js'

/** SQL for "this video's run dates include today". Both days are included. */
export const RUNNING = (video: string, timeZone: string) =>
  `(coalesce(${video}.run_from, '-infinity') <= (now() AT TIME ZONE ${timeZone})::date
    AND coalesce(${video}.run_until, 'infinity') >= (now() AT TIME ZONE ${timeZone})::date)`

/**
 * Raises playlist_version on every screen with an ad that started or ended since the last run.
 * It remembers the last day it handled, so a server that was off at midnight catches up.
 */
export class RunDates {
  private handled = ''
  private format: Intl.DateTimeFormat
  constructor(private db: Db, private timeZone: string) {
    this.format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  }

  /** Cheap when the day has not changed, so players call it too and see the change at midnight exactly. */
  async catchUp() {
    if (this.format.format() === this.handled) return
    this.handled = (await this.run()).day
  }

  run(): Promise<{ day: string; screens: number }> {
    return this.db.tx(async (sql) => {
      const today = '(now() AT TIME ZONE $1)::date'
      await sql.query(`INSERT INTO run_date_state (day) VALUES (${today}) ON CONFLICT DO NOTHING`, [this.timeZone])
      const { rows: state } = await sql.query(`SELECT day, ${today} AS today FROM run_date_state FOR UPDATE`, [this.timeZone])
      const { day, today: now } = state[0]
      if (day >= now) return { day: now, screens: 0 }
      const { rows } = await sql.query(
        `SELECT DISTINCT sv.screen_id FROM screen_videos sv JOIN videos v ON v.id = sv.video_id
         WHERE (v.run_from > $1 AND v.run_from <= $2) OR (v.run_until >= $1 AND v.run_until < $2)`,
        [day, now])
      await bumpScreens(sql, rows.map((r) => r.screen_id))
      await sql.query('UPDATE run_date_state SET day = $1', [now])
      return { day: now, screens: rows.length }
    })
  }
}
