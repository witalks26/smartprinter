import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Agent, addArea, addScreen, Box, dayFromNow, details, freshApp, newAgent, uploadVideo } from './helpers.js'

let built: Awaited<ReturnType<typeof freshApp>>
const sql = (text: string, values: unknown[] = []) => built.ctx.db.system.query(text, values)
async function setUp(name: string) {
  const agent = await newAgent(built, name)
  const area = await addArea(agent, `${name} area`)
  const screen = await addScreen(agent, area, `${name} screen`)
  const video = await uploadVideo(built, agent, undefined, { title: `${name} video` })
  await agent.put(`/api/screens/${screen.id}/playlist`, { videoIds: [video] })
  const box = new Box(built.app)
  await box.pair(screen.pairingCode)
  return { agent, area, screen: screen.id, video, box }
}
let x: Awaited<ReturnType<typeof setUp>>
let y: Awaited<ReturnType<typeof setUp>>
/** Everything agent Y has, to prove that nothing changed. */
const snapshot = async () => JSON.stringify([
  ...(await Promise.all(['areas', 'videos', 'screen_videos'].map((t) => sql(`SELECT t.* FROM ${t} t JOIN agents a ON a.id = t.agent_id WHERE a.email = $1 ORDER BY t.id`, [y.agent.contact])))).map((r) => r.rows),
  (await sql('SELECT * FROM screens WHERE id = $1', [y.screen])).rows,
])

beforeAll(async () => {
  built = await freshApp()
  x = await setUp('X')
  y = await setUp('Y')
})
afterAll(() => built.app.close())

describe('agents are kept apart', () => {
  it("never lists another agent's things", async () => {
    await y.box.call('POST', '/api/player/plays', { plays: [{ video_id: y.video, started_at: new Date().toISOString(), duration_sec: 6 }] })
    const pages = ['/api/areas', '/api/screens', '/api/videos', '/api/dashboard', `/api/plays?from=${dayFromNow(-1)}&to=${dayFromNow(0)}`]
    for (const url of pages) {
      const { status, res } = await x.agent.get(url)
      expect(status).toBe(200)
      for (const secret of ['Y area', 'Y screen', 'Y video', y.area, y.screen, y.video]) expect(res.body).not.toContain(secret)
    }
    expect((await x.agent.get('/api/dashboard')).json).toMatchObject({ areas: 1, videos: 1, playsToday: 0 })
  })

  it("answers 404 to every attempt with another agent's ids, and changes nothing", async () => {
    const before = await snapshot()
    const tries: [Parameters<Agent['call']>[0], string, unknown?][] = [
      ['PATCH', `/api/areas/${y.area}`, { name: 'Mine' }],
      ['DELETE', `/api/areas/${y.area}`],
      ['PUT', `/api/areas/${y.area}/playlist`, { videoIds: [x.video] }],
      ['GET', `/api/screens/${y.screen}`],
      ['PATCH', `/api/screens/${y.screen}`, { name: 'Mine' }],
      ['DELETE', `/api/screens/${y.screen}`],
      ['POST', `/api/screens/${y.screen}/pairing-code`, {}],
      ['POST', `/api/screens/${y.screen}/unpair`, {}],
      ['GET', `/api/screens/${y.screen}/playlist`],
      ['PUT', `/api/screens/${y.screen}/playlist`, { videoIds: [x.video] }],
      ['POST', '/api/screens', { areaId: y.area, name: 'Mine' }],
      ['PATCH', `/api/screens/${x.screen}`, { areaId: y.area }],
      ['PUT', `/api/screens/${x.screen}/playlist`, { videoIds: [y.video] }],
      ['PUT', `/api/areas/${x.area}/playlist`, { videoIds: [x.video, y.video] }],
      ['GET', `/api/videos/${y.video}/link`],
      ['PATCH', `/api/videos/${y.video}`, { title: 'Mine' }],
      ['PUT', `/api/videos/${y.video}/screens`, { screenIds: [x.screen] }],
      ['PUT', `/api/videos/${x.video}/screens`, { screenIds: [x.screen, y.screen] }],
      ['DELETE', `/api/videos/${y.video}`],
      ['POST', `/api/videos/${y.video}/complete`, {}],
    ]
    for (const [method, url, body] of tries) {
      expect(`${method} ${url} ${(await x.agent.call(method, url, body)).status}`).toBe(`${method} ${url} 404`)
    }
    const upload = (await y.agent.post('/api/videos/upload', { ...details, fileName: 'a.mp4', sizeBytes: 100 })).json
    expect((await x.agent.post(`/api/videos/${upload.id}/part-url`, { number: 1 })).status).toBe(404)
    await sql('UPDATE videos SET deleted_at = now(), files_deleted_at = now() WHERE id = $1', [upload.id])
    await sql('DELETE FROM videos WHERE id = $1', [upload.id])
    expect(await snapshot()).toBe(before)
    expect(await x.box.playing()).toEqual([x.video])
    expect(await y.box.playing()).toEqual([y.video])
  })

  it("does not take reports from a box about another agent's video", async () => {
    const plays = [{ video_id: y.video, started_at: new Date().toISOString(), duration_sec: 6 }]
    expect((await x.box.call('POST', '/api/player/plays', { plays })).json).toEqual({ stored: 0, skipped: 1 })
    await x.box.call('POST', '/api/player/heartbeat', { now_playing_video_id: y.video })
    expect((await x.agent.get(`/api/screens/${x.screen}`)).json.screen).toMatchObject({ status: 'online', nowPlaying: null })
  })

  it('needs a valid device token for the player, and a panel cookie is not one', async () => {
    expect((await new Box(built.app).playlist()).status).toBe(401)
    expect((await new Box(built.app, 'a'.repeat(43)).playlist()).status).toBe(401)
    expect((await x.agent.get('/api/player/playlist')).status).toBe(401)
    expect((await new Box(built.app, x.box.token).call('GET', '/api/videos')).status).toBe(401)
  })

  it('holds in the database too, even if a query forgets the agent', async () => {
    const { rows } = await sql('SELECT id FROM agents WHERE email = $1', [x.agent.contact])
    const id = rows[0].id
    await built.ctx.db.forAgent(id, async (tenant) => {
      for (const table of ['agents', 'areas', 'screens', 'videos', 'screen_videos', 'plays']) {
        const { rows: seen } = await tenant.query(`SELECT DISTINCT ${table === 'agents' ? 'id' : 'agent_id'} AS owner FROM ${table}`)
        for (const r of seen) expect(r.owner).toBe(id)
      }
      expect((await tenant.query("UPDATE videos SET title = 'Mine'")).rowCount).toBe(1)
    })
    const refused = (text: string) => expect(built.ctx.db.forAgent(id, (tenant) => tenant.query(text))).rejects.toThrow(/denied|policy/)
    await refused('SELECT * FROM sessions')
    await refused('SELECT * FROM platform_admins')
    await refused("UPDATE agents SET status = 'active'")
    await refused('UPDATE agents SET storage_limit_bytes = 1')
    await refused('DELETE FROM plays')
    await refused(`INSERT INTO areas (agent_id, name) SELECT '${(await sql('SELECT id FROM agents WHERE email = $1', [y.agent.contact])).rows[0].id}', 'Mine'`)
  })
})
