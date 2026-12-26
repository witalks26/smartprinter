import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Agent, addArea, addScreen, Box, freshApp, newAgent, uploadVideo } from './helpers.js'

let built: Awaited<ReturnType<typeof freshApp>>
let agent: Agent
const sql = (text: string, values: unknown[] = []) => built.ctx.db.system.query(text, values)
beforeAll(async () => {
  built = await freshApp()
  agent = await newAgent(built)
})
afterAll(() => built.app.close())

describe('areas and screens', () => {
  it('adds two areas with two screens each, every screen with its own code', async () => {
    const codes = new Set<string>()
    for (const area of ['Area A', 'Area B']) {
      const id = await addArea(agent, area)
      for (const name of ['1', '2']) codes.add((await addScreen(agent, id, name)).pairingCode)
    }
    expect(codes.size).toBe(4)
    for (const code of codes) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/)
    const { screens } = (await agent.get('/api/screens')).json
    expect(screens.map((s: any) => `${s.areaName} ${s.name} ${s.status}`)).toEqual([
      'Area A 1 unpaired', 'Area A 2 unpaired', 'Area B 1 unpaired', 'Area B 2 unpaired'])
    expect((await agent.get('/api/dashboard')).json).toMatchObject({ areas: 2, screens: { online: 0, offline: 0, unpaired: 4 } })
  })

  it('renames an area and deletes it only when it has no screens', async () => {
    const id = await addArea(agent, 'Old name')
    await agent.patch(`/api/areas/${id}`, { name: 'New name' })
    const screen = await addScreen(agent, id, 'S')
    expect((await agent.delete(`/api/areas/${id}`)).json.error).toBe('area_has_screens')
    await agent.delete(`/api/screens/${screen.id}`)
    expect((await agent.delete(`/api/areas/${id}`)).status).toBe(200)
    expect((await agent.get('/api/areas')).json.areas.map((a: any) => a.name)).toEqual(['Area A', 'Area B'])
    expect((await agent.post('/api/screens', { areaId: id, name: 'S' })).status).toBe(404)
  })

  it('pairs once per code, and never with an expired or replaced code', async () => {
    const area = await addArea(agent, 'Pairing')
    const screen = await addScreen(agent, area, 'P1')
    const box = new Box(built.app)
    const typed = `${screen.pairingCode.slice(0, 3)}-${screen.pairingCode.slice(3)}`.toLowerCase()
    expect((await box.pair(typed)).json).toMatchObject({ screen_id: screen.id, screen_name: 'P1', sync_interval_sec: 60 })
    expect((await new Box(built.app).pair(screen.pairingCode)).json.error).toBe('bad_code')
    expect((await agent.post(`/api/screens/${screen.id}/pairing-code`)).json.error).toBe('already_paired')
    const { rows } = await sql('SELECT device_token_hash FROM screens WHERE id = $1', [screen.id])
    expect(rows[0].device_token_hash).not.toContain(box.token)

    const second = await addScreen(agent, area, 'P2')
    const fresh = (await agent.post(`/api/screens/${second.id}/pairing-code`)).json.screen.pairingCode
    expect((await new Box(built.app).pair(second.pairingCode)).status).toBe(400)
    await sql("UPDATE screens SET pairing_code_expires_at = now() - interval '1 second' WHERE id = $1", [second.id])
    expect((await agent.get(`/api/screens/${second.id}`)).json.screen.pairingCode).toBeNull()
    expect((await new Box(built.app).pair(fresh)).status).toBe(400)
  })

  it('lets only one of two boxes use a code at the same moment', async () => {
    const screen = await addScreen(agent, await addArea(agent, 'Race'), 'R1')
    const results = await Promise.all([1, 2, 3, 4].map(() => new Box(built.app).pair(screen.pairingCode)))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
  })

  it('stops guessing after 10 tries', async () => {
    const box = new Box(built.app)
    for (let i = 0; i < 10; i++) expect((await box.pair('AAAAAA')).status).toBe(400)
    expect((await box.pair('AAAAAA')).status).toBe(429)
  })

  it('unpairs: the old token stops working and a new code appears', async () => {
    const screen = await addScreen(agent, await addArea(agent, 'Unpair'), 'U1')
    const box = new Box(built.app)
    await box.pair(screen.pairingCode)
    expect((await box.playlist()).status).toBe(200)
    const after = (await agent.post(`/api/screens/${screen.id}/unpair`)).json.screen
    expect(after).toMatchObject({ status: 'unpaired', pairedAt: null })
    expect(after.pairingCode).toMatch(/^\w{6}$/)
    for (const res of [await box.playlist(), await box.call('POST', '/api/player/heartbeat', {}), await box.call('POST', '/api/player/plays', { plays: [] })]) {
      expect(res).toMatchObject({ status: 401, json: { error: 'unpaired' } })
    }
  })

  it('shows Online with what is playing, then Offline after 5 minutes without a heartbeat', async () => {
    const screen = await addScreen(agent, await addArea(agent, 'Status'), 'S1')
    const video = await uploadVideo(built, agent, undefined, { title: 'Gold offer' })
    const box = new Box(built.app)
    await box.pair(screen.pairingCode)
    const beat = await box.call('POST', '/api/player/heartbeat', {
      now_playing_video_id: video, app_version: '1.0', free_storage_bytes: 5_000_000_000, last_sync_at: new Date().toISOString(), last_error: null })
    expect(beat.json.playlist_version).toBe(1)
    const status = async () => (await agent.get(`/api/screens/${screen.id}`)).json.screen
    expect(await status()).toMatchObject({ status: 'online', nowPlaying: 'Gold offer', appVersion: '1.0', freeStorageBytes: 5_000_000_000 })
    await sql("UPDATE screens SET last_seen_at = now() - interval '4 minutes 50 seconds' WHERE id = $1", [screen.id])
    expect((await status()).status).toBe('online')
    await sql("UPDATE screens SET last_seen_at = now() - interval '5 minutes 1 second' WHERE id = $1", [screen.id])
    expect(await status()).toMatchObject({ status: 'offline', nowPlaying: null })
  })

  it('sends sound, orientation and sync interval changes to the player', async () => {
    const screen = await addScreen(agent, await addArea(agent, 'Settings'), 'T1')
    const box = new Box(built.app)
    await box.pair(screen.pairingCode)
    const first = (await box.playlist()).json
    expect(first).toMatchObject({ muted: true, orientation: 'landscape', sync_interval_sec: 60, items: [] })
    expect((await box.playlist(first.playlist_version)).status).toBe(304)
    await agent.patch(`/api/screens/${screen.id}`, { muted: false, orientation: 'portrait' })
    await agent.patch('/api/settings', { syncIntervalSec: 30 })
    expect((await box.playlist(first.playlist_version)).json).toMatchObject({ muted: false, orientation: 'portrait', sync_interval_sec: 30 })
  })
})
