import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCleanup } from '../src/cleanup.js'
import { judge } from '../src/probe.js'
import { partsOf, thumbKey, videoKey } from '../src/storage.js'
import { type Agent, details, freshApp, makeVideo, newAgent, sendParts, uploadVideo, videoOf } from './helpers.js'

let built: Awaited<ReturnType<typeof freshApp>>
let agent: Agent
const sql = (text: string, values: unknown[] = []) => built.ctx.db.system.query(text, values)
const agentId = async () => (await sql('SELECT id FROM agents WHERE email = $1', [agent.contact])).rows[0].id as string
const quiet = { info: () => {}, error: () => {} }
beforeAll(async () => {
  built = await freshApp()
  agent = await newAgent(built)
})
afterAll(() => built.app.close())

describe('video upload', () => {
  it('accepts a 1080p H.264 MP4 and shows its length, size and thumbnail', async () => {
    const bytes = makeVideo({ audio: 'aac' })
    const id = await uploadVideo(built, agent, bytes, { title: 'Sale' })
    const video = await videoOf(agent, id)
    expect(video).toMatchObject({ title: 'Sale', status: 'ready', width: 1920, height: 1080, codec: 'h264', sizeBytes: bytes.length })
    expect(video.durationSec).toBeCloseTo(6, 0)
    const thumb = await fetch(video.thumbUrl)
    expect(Buffer.from(await thumb.arrayBuffer()).subarray(0, 2).toString('hex')).toBe('ffd8') // a JPEG
    const { url } = (await agent.get(`/api/videos/${id}/link`)).json
    const back = Buffer.from(await (await fetch(url)).arrayBuffer())
    const { rows } = await sql('SELECT sha256 FROM videos WHERE id = $1', [id])
    expect(rows[0].sha256).toBe(createHash('sha256').update(back).digest('hex'))
    expect(back.equals(bytes)).toBe(true)
  })

  it.each([
    ['HEVC', () => makeVideo({ codec: 'libx265' }), 'codec'],
    ['4K', () => makeVideo({ size: '3840x2160' }), 'resolution'],
    ['a renamed .exe', () => Buffer.concat([Buffer.from('MZ'), Buffer.alloc(50_000, 7)]), 'not_video'],
    ['60 fps', () => makeVideo({ fps: 60 }), 'fps'],
    ['MP3 sound', () => makeVideo({ audio: 'libmp3lame' }), 'audio'],
    ['3 seconds', () => makeVideo({ seconds: 3 }), 'too_short'],
    ['a cut-off file', () => makeVideo().subarray(0, 3000), 'not_video'],
  ])('rejects %s with a reason and keeps no file', async (_name, bytes, reason) => {
    const id = await uploadVideo(built, agent, bytes())
    expect(await videoOf(agent, id)).toMatchObject({ status: 'rejected', rejectReason: reason })
    expect(await built.ctx.storage.size(videoKey(await agentId(), id))).toBeNull()
  })

  it('does not follow links inside a file that only pretends to be a video', async () => {
    const playlist = Buffer.from('#EXTM3U\n#EXT-X-TARGETDURATION:9\n#EXTINF:9,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n')
    expect(await videoOf(agent, await uploadVideo(built, agent, playlist))).toMatchObject({ rejectReason: 'not_video' })
  })

  it('accepts upright phone video, stored sideways or not', async () => {
    expect(await videoOf(agent, await uploadVideo(built, agent, makeVideo({ size: '1080x1920' })))).toMatchObject({ status: 'ready', width: 1080 })
    const turned = judge({ streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1920, height: 1080, avg_frame_rate: '30000/1001', duration: '8', side_data_list: [{ rotation: -90 }] }] })
    expect(turned).toMatchObject({ reason: null, facts: { width: 1080, height: 1920 } })
  })

  it('refuses wrong names, sizes and dates before any upload', async () => {
    const start = async (more: object) => (await agent.post('/api/videos/upload', { ...details, fileName: 'a.mp4', sizeBytes: 1000, ...more })).json.error
    expect(await start({ fileName: 'a.exe' })).toBe('type_not_allowed')
    expect(await start({ sizeBytes: 0 })).toBe('file_empty')
    expect(await start({ sizeBytes: 500 * 1024 * 1024 + 1 })).toBe('file_too_big')
    expect(await start({ runFrom: '2027-01-10', runUntil: '2027-01-09' })).toBe('bad_dates')
    expect(await start({ runFrom: '2027-02-31' })).toBe('bad_input')
  })

  it('uploads in parts, gives a new link for one part, and waits for all of them', async () => {
    const bytes = Buffer.alloc(9 * 1024 * 1024, 1) // two parts
    const { id, parts } = (await agent.post('/api/videos/upload', { ...details, fileName: 'a.mp4', sizeBytes: bytes.length })).json
    expect(parts.map((p: any) => p.sizeBytes)).toEqual(partsOf(bytes.length).map((p) => p.sizeBytes))
    await sendParts([parts[0]], bytes)
    expect((await agent.post(`/api/videos/${id}/complete`)).json.error).toBe('upload_incomplete')
    expect((await agent.post(`/api/videos/${id}/part-url`, { number: 3 })).status).toBe(404)
    const { url } = (await agent.post(`/api/videos/${id}/part-url`, { number: 2 })).json
    const size = parts[1].sizeBytes
    expect((await fetch(url, { method: 'PUT', body: new Uint8Array(size + 1) })).status).toBe(403) // not the signed size
    expect((await fetch(url, { method: 'PUT', body: new Uint8Array(size) })).status).toBe(200)
    expect((await agent.post(`/api/videos/${id}/complete`)).json.status).toBe('checking')
    expect((await agent.post(`/api/videos/${id}/complete`)).status).toBe(200) // asked again after a lost answer
    await built.ctx.checker.idle()
    // The upload is closed, so nobody can swap the file after the check.
    expect((await fetch(url, { method: 'PUT', body: new Uint8Array(size) })).status).toBe(404)
  })

  it('finishes when storage joined the parts but the answer was lost', async () => {
    const bytes = makeVideo()
    const { id, parts } = (await agent.post('/api/videos/upload', { ...details, fileName: 'a.mp4', sizeBytes: bytes.length })).json
    await sendParts(parts, bytes)
    const { rows } = await sql('SELECT upload_id, storage_key FROM videos WHERE id = $1', [id])
    await built.ctx.storage.finishUpload(rows[0].storage_key, rows[0].upload_id, bytes.length)
    expect((await agent.post(`/api/videos/${id}/complete`)).json.status).toBe('checking')
    await built.ctx.checker.idle()
    expect((await videoOf(agent, id)).status).toBe('ready')
  })

  it('stops at the storage limit, counting uploads still running', async () => {
    const other = await newAgent(built)
    await sql('UPDATE agents SET storage_limit_bytes = 1500 WHERE email = $1', [other.contact])
    const start = () => other.post('/api/videos/upload', { ...details, fileName: 'a.mp4', sizeBytes: 1000 })
    const both = await Promise.all([start(), start()])
    expect(both.map((r) => r.status).sort()).toEqual([201, 409])
    expect(both.find((r) => r.status === 409)!.json.error).toBe('storage_full')
  })

  it('deletes files with the video, and removes uploads nobody finished', async () => {
    const id = await uploadVideo(built, agent)
    const keys = [videoKey(await agentId(), id), thumbKey(await agentId(), id)]
    for (const key of keys) expect(await built.ctx.storage.size(key)).toBeGreaterThan(0)
    await agent.delete(`/api/videos/${id}`)
    for (const key of keys) expect(await built.ctx.storage.size(key)).toBeNull()
    expect(await videoOf(agent, id)).toBeUndefined()

    const { id: left, parts } = (await agent.post('/api/videos/upload', { ...details, fileName: 'a.mp4', sizeBytes: 1000 })).json
    await runCleanup(built.ctx.db, built.ctx.storage, quiet)
    expect(await videoOf(agent, left)).toBeDefined()
    await sql("UPDATE videos SET created_at = now() - interval '25 hours' WHERE id = $1", [left])
    await runCleanup(built.ctx.db, built.ctx.storage, quiet)
    expect(await videoOf(agent, left)).toBeUndefined()
    expect((await fetch(parts[0].url, { method: 'PUT', body: new Uint8Array(1000) })).status).toBe(404)
  })

  it('checks a video again after the server was restarted in the middle', async () => {
    const id = await uploadVideo(built, agent)
    await sql("UPDATE videos SET status = 'checking', check_started_at = now() - interval '1 hour' WHERE id = $1", [id])
    await built.ctx.checker.retryStuck()
    await built.ctx.checker.idle()
    expect((await videoOf(agent, id)).status).toBe('ready')
  })
})
