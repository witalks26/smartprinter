import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Agent, addArea, addScreen, Box, dayFromNow, freshApp, newAgent, uploadVideo, videoOf } from './helpers.js'

let built: Awaited<ReturnType<typeof freshApp>>
let agent: Agent
let areaA: string
let v: string[]
const screens: Record<string, string> = {}
const box: Record<string, Box> = {}
const sql = (text: string, values: unknown[] = []) => built.ctx.db.system.query(text, values)
const setList = (name: string, videoIds: string[]) => agent.put(`/api/screens/${screens[name]}/playlist`, { videoIds })
const version = async (name: string) => (await box[name]!.playlist()).json.playlist_version as number

beforeAll(async () => {
  built = await freshApp()
  agent = await newAgent(built)
  areaA = await addArea(agent, 'Area A')
  const areaB = await addArea(agent, 'Area B')
  for (const name of ['A1', 'A2', 'B1']) {
    const screen = await addScreen(agent, name.startsWith('A') ? areaA : areaB, name)
    screens[name] = screen.id
    box[name] = new Box(built.app)
    await box[name].pair(screen.pairingCode)
  }
  v = []
  for (const title of ['One', 'Two', 'Three']) v.push(await uploadVideo(built, agent, undefined, { title }))
})
afterAll(() => built.app.close())

describe('playlists', () => {
  it('gives each screen exactly its videos, in order, with working links', async () => {
    await setList('A1', v)
    await setList('B1', [v[1]!])
    expect(await box.A1!.playing()).toEqual(v)
    expect(await box.B1!.playing()).toEqual([v[1]])
    const item = (await box.B1!.playlist()).json.items[0]
    expect(item).toMatchObject({ width: 1920, height: 1080, run_from: null, run_until: null })
    const file = await fetch(item.url)
    expect((await file.arrayBuffer()).byteLength).toBe(item.size_bytes)
  })

  it('raises the version of the changed screen only, and not when nothing changed', async () => {
    const [a, b] = [await version('A1'), await version('B1')]
    await setList('A1', [v[2]!, v[0]!, v[1]!])
    expect(await version('A1')).toBe(a + 1)
    expect(await version('B1')).toBe(b)
    await setList('A1', [v[2]!, v[0]!, v[1]!])
    expect(await version('A1')).toBe(a + 1)
    expect((await box.A1!.playlist(a + 1)).status).toBe(304)
    expect((await box.A1!.playlist(a)).json.items[0].video_id).toBe(v[2])
  })

  it('applies one list to every screen in the area', async () => {
    const b = await version('B1')
    expect((await agent.put(`/api/areas/${areaA}/playlist`, { videoIds: [v[1], v[0]] })).json.screens).toBe(2)
    expect(await box.A1!.playing()).toEqual([v[1], v[0]])
    expect(await box.A2!.playing()).toEqual([v[1], v[0]])
    expect(await version('B1')).toBe(b)
  })

  it('refuses unknown, repeated and unfinished videos, and keeps the old list', async () => {
    const before = await box.A1!.playing()
    expect((await setList('A1', [v[0]!, crypto.randomUUID()])).status).toBe(404)
    expect((await setList('A1', [v[0]!, v[0]!])).status).toBe(400)
    const rejected = await uploadVideo(built, agent, Buffer.from('not a video'))
    expect((await setList('A1', [rejected])).status).toBe(404)
    expect(await box.A1!.playing()).toEqual(before)
  })

  it('survives two devices saving at the same time', async () => {
    const results = await Promise.all([setList('A1', v), setList('A1', [v[2]!]), agent.put(`/api/areas/${areaA}/playlist`, { videoIds: [v[0]] })])
    expect(results.map((r) => r.status)).toEqual([200, 200, 200])
    expect([1, 3]).toContain((await box.A1!.playing()).length)
  })

  it('puts a video on the ticked screens and takes it off the others', async () => {
    const extra = await uploadVideo(built, agent)
    await setList('A1', [v[0]!, v[1]!])
    await setList('A2', [extra, v[1]!])
    await setList('B1', [v[2]!])
    const before = [await version('A1'), await version('A2'), await version('B1')]
    const tick = (...names: string[]) => agent.put(`/api/videos/${extra}/screens`, { screenIds: names.map((n) => screens[n]) })
    expect((await tick('A1', 'B1')).status).toBe(200)
    expect([await box.A1!.playing(), await box.A2!.playing(), await box.B1!.playing()]).toEqual([[v[0], v[1], extra], [v[1]], [v[2], extra]])
    expect([await version('A1'), await version('A2'), await version('B1')]).toEqual(before.map((n) => n + 1))
    await tick('A1', 'B1') // nothing new, so no screen has to sync
    expect(await version('A1')).toBe(before[0]! + 1)
    await agent.delete(`/api/videos/${extra}`)
  })

  it('takes a deleted video off every screen', async () => {
    const extra = await uploadVideo(built, agent)
    await setList('A1', [extra, v[0]!])
    await setList('B1', [extra])
    expect((await videoOf(agent, extra)).screens.map((s: any) => s.name)).toEqual(['A1', 'B1'])
    const b = await version('B1')
    await agent.delete(`/api/videos/${extra}`)
    expect(await box.A1!.playing()).toEqual([v[0]])
    expect((await box.B1!.playlist(b)).json.items).toEqual([])
  })
})

describe('run dates', () => {
  it('plays from the first day to the last day, both included', async () => {
    await setList('B1', [v[0]!])
    const set = async (runFrom: string | null, runUntil: string | null) => {
      const before = await version('B1')
      await agent.patch(`/api/videos/${v[0]}`, { runFrom, runUntil })
      expect(await version('B1')).toBe(before + 1) // the player hears about it at its next sync
      return [(await box.B1!.playing()).length, (await videoOf(agent, v[0]!)).runState]
    }
    expect(await set(dayFromNow(0), dayFromNow(0))).toEqual([1, 'running'])
    expect(await set(dayFromNow(1), dayFromNow(5))).toEqual([0, 'upcoming'])
    expect(await set(dayFromNow(-5), dayFromNow(-1))).toEqual([0, 'ended'])
    expect(await set(null, dayFromNow(3))).toEqual([1, 'running'])
    expect((await agent.patch(`/api/videos/${v[0]}`, { runFrom: dayFromNow(4) })).json.error).toBe('bad_dates')
  })

  it('announces ads that ended or started when the day changes, once', async () => {
    const [ends, starts, stays] = v as [string, string, string]
    await agent.patch(`/api/videos/${ends}`, { runFrom: null, runUntil: dayFromNow(-1) })
    await agent.patch(`/api/videos/${starts}`, { runFrom: dayFromNow(0), runUntil: null })
    await setList('A1', [ends, stays])
    await setList('A2', [starts])
    await setList('B1', [stays])
    const before = { A1: await version('A1'), A2: await version('A2'), B1: await version('B1') }
    // As if the last run was yesterday: the ad that ran until yesterday is now over.
    await sql('UPDATE run_date_state SET day = $1', [dayFromNow(-1)])
    expect((await built.ctx.runDates.run()).screens).toBe(2)
    expect((await box.A1!.playlist(before.A1)).json).toMatchObject({ playlist_version: before.A1 + 1, items: [{ video_id: stays }] })
    expect(await version('A2')).toBe(before.A2 + 1)
    expect((await box.B1!.playlist(before.B1)).status).toBe(304)
    expect((await built.ctx.runDates.run()).screens).toBe(0)
  })

  it('catches up when the server was off for days', async () => {
    await agent.patch(`/api/videos/${v[0]}`, { runFrom: null, runUntil: dayFromNow(-3) })
    const before = await version('A1')
    await sql('UPDATE run_date_state SET day = $1', [dayFromNow(-5)])
    await built.ctx.runDates.run()
    expect(await version('A1')).toBe(before + 1)
  })
})

describe('proof of play', () => {
  const report = async (from = dayFromNow(-1), to = dayFromNow(0)) => (await agent.get(`/api/plays?from=${from}&to=${to}`)).json
  const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString()

  it('stores plays once, even when a batch is sent twice', async () => {
    await sql("UPDATE screens SET created_at = now() - interval '3 days'")
    const plays = [
      { video_id: v[0], started_at: at(100), duration_sec: 6 },
      { video_id: v[1], started_at: at(94), duration_sec: 6 },
      { video_id: v[0], started_at: at(88), duration_sec: 2.5 },
    ]
    expect((await box.A1!.call('POST', '/api/player/plays', { plays })).json).toEqual({ stored: 3, skipped: 0 })
    expect((await box.A1!.call('POST', '/api/player/plays', { plays })).json).toEqual({ stored: 0, skipped: 3 })
    await box.B1!.call('POST', '/api/player/plays', { plays: [plays[0]] })
    const { total, rows } = await report()
    expect(total).toBe(4)
    expect(rows.map((r: any) => [r.title, r.screenName, r.plays, r.seconds])).toEqual([['One', 'A1', 2, 9], ['One', 'B1', 1, 6], ['Two', 'A1', 1, 6]])
    expect(rows[0].advertiserName).toBe('Sri Sai Builders')
  })

  it('skips impossible times and unknown videos but keeps the rest', async () => {
    const plays = [
      { video_id: v[2], started_at: '1970-01-01T00:00:10Z', duration_sec: 6 },
      { video_id: v[2], started_at: at(-3600), duration_sec: 6 },
      { video_id: crypto.randomUUID(), started_at: at(50), duration_sec: 6 },
      { video_id: v[2], started_at: at(50), duration_sec: 6 },
    ]
    expect((await box.A2!.call('POST', '/api/player/plays', { plays })).json).toEqual({ stored: 1, skipped: 3 })
  })

  it('counts by day in the local time zone', async () => {
    const started_at = `${dayFromNow(-1)}T23:59:59+05:30`
    await box.A2!.call('POST', '/api/player/plays', { plays: [{ video_id: v[2], started_at, duration_sec: 6 }] })
    expect((await report(dayFromNow(-1), dayFromNow(-1))).total).toBe(1)
  })

  it('keeps the record after the video and the screen are deleted, and takes late reports', async () => {
    const before = (await report()).total
    await agent.delete(`/api/videos/${v[0]}`)
    const late = { video_id: v[0], started_at: at(20), duration_sec: 6 }
    expect((await box.A1!.call('POST', '/api/player/plays', { plays: [late] })).json.stored).toBe(1)
    await agent.delete(`/api/screens/${screens.B1}`)
    const { total, rows } = await report()
    expect(total).toBe(before + 1)
    expect(rows.some((r: any) => r.title === 'One' && r.screenName === 'B1')).toBe(true)
  })
})
