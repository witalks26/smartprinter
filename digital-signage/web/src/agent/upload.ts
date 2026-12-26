import { useSyncExternalStore } from 'react'
import { api, ApiError, codeOf } from '../api'

/** Uploads live outside the pages, so the agent can look at other pages while a video is sent. */
export interface Upload {
  key: number
  title: string
  sent: number
  total: number
  state: 'sending' | 'waiting' | 'finishing'
  error: string | null
}
export interface Details { title: string; advertiserName: string; runFrom: string | null; runUntil: string | null }
interface Part { number: number; sizeBytes: number; url: string }

const PARALLEL = 3
const TRIES = 8
let uploads: Upload[] = []
let nextKey = 1
const stops = new Map<number, () => void>()
const listeners = new Set<() => void>()
const set = (key: number, change: Partial<Upload> | null) => {
  uploads = change ? uploads.map((u) => (u.key === key ? { ...u, ...change } : u)) : uploads.filter((u) => u.key !== key)
  for (const tell of listeners) tell()
}

export const useUploads = () =>
  useSyncExternalStore((tell) => { listeners.add(tell); return () => void listeners.delete(tell) }, () => uploads)

export const cancelUpload = (key: number) => {
  stops.get(key)?.()
  set(key, null)
}

window.addEventListener('beforeunload', (e) => {
  if (uploads.some((u) => !u.error)) e.preventDefault()
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const online = () => navigator.onLine ? Promise.resolve() : new Promise((resolve) => window.addEventListener('online', resolve, { once: true }))

/** One part. Resolves to the HTTP status, 0 when the connection broke. */
function put(url: string, body: Blob, signal: AbortSignal, progress: (sent: number) => void) {
  return new Promise<number>((resolve) => {
    const xhr = new XMLHttpRequest() // fetch cannot report upload progress
    let stalled: ReturnType<typeof setTimeout>
    const alive = () => {
      clearTimeout(stalled)
      stalled = setTimeout(() => xhr.abort(), 60_000)
    }
    xhr.open('PUT', url)
    xhr.upload.onprogress = (e) => { alive(); progress(e.loaded) }
    xhr.onloadend = () => { clearTimeout(stalled); resolve(xhr.status) }
    signal.addEventListener('abort', () => xhr.abort(), { once: true })
    alive()
    xhr.send(body)
  })
}

export async function startUpload(file: File, details: Details) {
  const key = nextKey++
  uploads = [...uploads, { key, title: details.title, sent: 0, total: file.size, state: 'sending', error: null }]
  set(key, {})
  const stop = new AbortController()
  let id: string | undefined
  stops.set(key, () => {
    stop.abort()
    if (id) void api('DELETE', `/api/videos/${id}`).catch(() => {}) // otherwise removed after a day
  })
  try {
    const started = await api<{ id: string; partBytes: number; parts: Part[] }>('POST', '/api/videos/upload', { ...details, fileName: file.name, sizeBytes: file.size })
    id = started.id
    if (stop.signal.aborted) return void stops.get(key)!()
    const sent = new Map<number, number>()
    const progress = (part: number, bytes: number) => {
      sent.set(part, bytes)
      set(key, { state: 'sending', sent: Math.min(file.size, [...sent.values()].reduce((a, b) => a + b, 0)) })
    }
    const waiting = [...started.parts]
    const sendParts = async () => {
      for (let part = waiting.shift(); part && !stop.signal.aborted; part = waiting.shift()) {
        const at = (part.number - 1) * started.partBytes
        const body = file.slice(at, at + part.sizeBytes)
        let url: string | null = part.url
        for (let tries = 1; !stop.signal.aborted; tries++) {
          url ??= await api<{ url: string }>('POST', `/api/videos/${id}/part-url`, { number: part.number }).then((r) => r.url, (err) => {
            if (codeOf(err) === 'network' && tries < TRIES) return null
            throw err
          })
          const status = url ? await put(url, body, stop.signal, (n) => progress(part!.number, n)) : 0
          if (status >= 200 && status < 300) {
            progress(part.number, part.sizeBytes)
            break
          }
          if (tries >= TRIES) throw new ApiError('network')
          url = null // the link may have run out: ask for a fresh one
          progress(part.number, 0)
          if (!navigator.onLine) set(key, { state: 'waiting' })
          await online()
          await wait(Math.min(30_000, 1000 * 2 ** (tries - 1)))
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: PARALLEL }, sendParts))
    } catch (err) {
      waiting.length = 0 // lets the other senders stop
      throw err
    }
    if (stop.signal.aborted) return
    set(key, { state: 'finishing' })
    for (let tries = 1; ; tries++) {
      try {
        await api('POST', `/api/videos/${id}/complete`)
        break
      } catch (err) {
        if (codeOf(err) !== 'network' || tries >= TRIES) throw err
        await online()
        await wait(2000)
      }
    }
    stops.delete(key)
    set(key, null)
  } catch (err) {
    if (!stop.signal.aborted) set(key, { error: codeOf(err) })
  }
}

/** Finds a 4K or too long video before it is sent. The server decides for certain; null means "looks fine". */
export function precheck(file: File): Promise<{ reason: string; size: string } | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    const url = URL.createObjectURL(file)
    const done = (result: { reason: string; size: string } | null) => {
      clearTimeout(timer)
      URL.revokeObjectURL(url)
      resolve(result)
    }
    const timer = setTimeout(() => done(null), 5000)
    video.preload = 'metadata'
    video.onerror = () => done(null)
    video.onloadedmetadata = () => {
      const { videoWidth: w, videoHeight: h, duration } = video
      const size = `${w} × ${h}`
      if (Math.max(w, h) > 1920 || Math.min(w, h) > 1080) done({ reason: 'resolution', size })
      else if (duration < 5) done({ reason: 'too_short', size })
      else if (Number.isFinite(duration) && duration > 600) done({ reason: 'too_long', size })
      else done(null)
    }
    video.src = url
  })
}
