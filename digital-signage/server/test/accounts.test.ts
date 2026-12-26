import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashPassword } from '../src/auth.js'
import { addArea, addScreen, Box, Client, freshApp, newAgent, uploadVideo, videoOf } from './helpers.js'

let built: Awaited<ReturnType<typeof freshApp>>
const mails: string[] = []
beforeAll(async () => {
  built = await freshApp({ mailer: { enabled: true, send: async (_to, _subject, text) => void mails.push(text) } })
})
afterAll(() => built.app.close())

describe('agent accounts', () => {
  it('signs up, signs out and signs in on two devices', async () => {
    const agent = await newAgent(built)
    expect((await agent.get('/api/auth/me')).json.agent).toMatchObject({ businessName: 'City Screens', syncIntervalSec: 60, defaultMuted: true })
    const phone = new Client(built.app)
    expect((await phone.post('/api/auth/login', { contact: agent.contact, password: 'wrong horse' })).status).toBe(401)
    expect((await phone.post('/api/auth/login', { contact: agent.contact, password: 'correct horse' })).status).toBe(200)
    await agent.post('/api/auth/logout')
    expect((await agent.get('/api/areas')).status).toBe(401)
    expect((await phone.get('/api/areas')).status).toBe(200)
  })

  it('accepts a phone number, and each contact only once', async () => {
    const body = { businessName: 'A', city: 'B', ownerName: 'C', contact: '98480 22338', password: 'correct horse' }
    expect((await new Client(built.app).post('/api/auth/signup', body)).status).toBe(201)
    expect((await new Client(built.app).post('/api/auth/signup', { ...body, contact: '+91 9848022338' })).json.error).toBe('contact_taken')
    expect((await new Client(built.app).post('/api/auth/login', { contact: '09848022338', password: 'correct horse' })).status).toBe(200)
  })

  it('refuses requests from other sites and without the CSRF token', async () => {
    const agent = await newAgent(built)
    expect((await agent.post('/api/areas', { name: 'X' }, { origin: 'https://evil.example' })).json.error).toBe('bad_origin')
    expect((await agent.post('/api/areas', { name: 'X' }, { 'x-csrf-token': 'wrong' })).json.error).toBe('bad_csrf')
    expect((await agent.get('/api/areas')).json.areas).toEqual([])
  })

  it('resets a password by email link, once', async () => {
    const agent = await newAgent(built)
    await new Client(built.app, '10.9.0.1').post('/api/auth/forgot', { contact: agent.contact })
    const token = /#(\S+)/.exec(mails.at(-1)!)![1]
    const visitor = new Client(built.app, '10.9.0.2')
    expect((await visitor.post('/api/auth/reset', { token, password: 'new password 1' })).status).toBe(200)
    expect((await visitor.post('/api/auth/reset', { token, password: 'new password 2' })).json.error).toBe('bad_reset')
    expect((await agent.get('/api/auth/me')).status).toBe(401) // signed out everywhere
    expect((await visitor.post('/api/auth/login', { contact: agent.contact, password: 'new password 1' })).status).toBe(200)
  })

  it('limits password guessing', async () => {
    const visitor = new Client(built.app, '10.9.0.3')
    let last = 0
    for (let i = 0; i < 31; i++) last = (await visitor.post('/api/auth/login', { contact: 'nobody@example.com', password: 'x' })).status
    expect(last).toBe(429)
  })
})

describe('platform admin', () => {
  it('suspends and restores an agent, sets storage, and disables a video', async () => {
    await built.ctx.db.system.query('INSERT INTO platform_admins (email, password_hash) VALUES ($1, $2)', ['admin@example.com', await hashPassword('admin password 1')])
    const agent = await newAgent(built, 'Suspend Me')
    const area = await addArea(agent, 'Area A')
    const screen = await addScreen(agent, area, 'A1')
    const video = await uploadVideo(built, agent)
    await agent.put(`/api/screens/${screen.id}/playlist`, { videoIds: [video] })
    const box = new Box(built.app)
    await box.pair(screen.pairingCode)
    const before = (await box.playlist()).json
    expect(before.items).toHaveLength(1)

    const admin = new Client(built.app, '10.9.0.4')
    expect((await agent.get('/api/admin/agents')).status).toBe(401) // an agent is no admin
    await admin.post('/api/admin/login', { email: 'admin@example.com', password: 'admin password 1' })
    const list = (await admin.get('/api/admin/agents')).json
    admin.csrf = list.csrf
    const row = list.agents.find((a: any) => a.businessName === 'Suspend Me')
    expect(row).toMatchObject({ screens: 1, screensOnline: 1, status: 'active' })
    expect((await admin.get('/api/admin/totals')).json.screens).toBe(1)
    expect((await admin.get('/api/areas')).status).toBe(401) // and an admin is no agent

    await admin.post(`/api/admin/agents/${row.id}/suspend`)
    expect((await agent.get('/api/areas')).status).toBe(401)
    expect((await new Client(built.app, '10.9.0.5').post('/api/auth/login', { contact: agent.contact, password: 'correct horse' })).json.error).toBe('suspended')
    // The box asks with the version it has, so an empty list must come with a new version.
    const during = await box.playlist(before.playlist_version)
    expect(during.status).toBe(200)
    expect(during.json.items).toEqual([])

    await admin.post(`/api/admin/agents/${row.id}/restore`)
    expect((await box.playlist(during.json.playlist_version)).json.items).toHaveLength(1)

    await agent.post('/api/auth/login', { contact: agent.contact, password: 'correct horse' })
    agent.csrf = (await agent.get('/api/auth/me')).json.csrf
    await admin.post(`/api/admin/videos/${video}/disable`)
    expect(await box.playing()).toEqual([])
    expect((await videoOf(agent, video)).status).toBe('disabled')
    await admin.post(`/api/admin/videos/${video}/enable`)
    expect(await box.playing()).toEqual([video])

    await admin.post(`/api/admin/agents/${row.id}/storage-limit`, { gigabytes: 20 })
    expect((await agent.get('/api/dashboard')).json.storage.limitBytes).toBe(20 * 1024 ** 3)
  })
})
