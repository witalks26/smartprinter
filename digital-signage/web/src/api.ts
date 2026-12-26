export class ApiError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}
export const codeOf = (err: unknown) => (err instanceof ApiError ? err.code : 'server_error')

let csrf = ''
export const setCsrf = (token: string) => {
  csrf = token
}

export async function api<T = { ok: true }>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { ...(method !== 'GET' && { 'x-csrf-token': csrf }), ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError('network')
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(json.error ?? 'server_error')
  return json
}

export interface Me {
  csrf: string
  agent: { businessName: string; city: string; ownerName: string; contact: string; syncIntervalSec: number; defaultMuted: boolean }
  options: { syncIntervals: number[] }
}
export interface StorageUse { usedBytes: number; limitBytes: number }
export interface Dashboard {
  screens: { online: number; offline: number; unpaired: number }
  areas: number; videos: number; playsToday: number; storage: StorageUse
}
export interface Area { id: string; name: string; screenCount: number }
export interface Screen {
  id: string; areaId: string; areaName: string; name: string; locationNote: string
  orientation: 'landscape' | 'portrait'; muted: boolean; status: 'online' | 'offline' | 'unpaired'
  videoCount: number; playlistVersion: number
  pairingCode: string | null; pairingCodeExpiresAt: string | null
  pairedAt: string | null; lastSeenAt: string | null; lastSyncAt: string | null; lastError: string | null
  nowPlaying: string | null; appVersion: string | null; freeStorageBytes: number | null
}
export interface Video {
  id: string; title: string; advertiserName: string; runFrom: string | null; runUntil: string | null
  runState: 'running' | 'upcoming' | 'ended'
  sizeBytes: number; durationSec: number | null; width: number | null; height: number | null; codec: string | null
  status: 'uploading' | 'checking' | 'ready' | 'rejected' | 'disabled'; rejectReason: string | null
  createdAt: string; thumbUrl: string | null
}
export interface LibraryVideo extends Video { screens: { id: string; name: string; areaName: string }[] }
export interface Library {
  videos: LibraryVideo[]; storage: StorageUse; limits: { maxBytes: number; extensions: string[]; partBytes: number }
}
export interface PlayReport {
  total: number; more: boolean
  rows: { videoId: string; title: string; advertiserName: string; screenId: string; screenName: string; areaName: string; plays: number; seconds: number; lastAt: string }[]
}
export interface AdminAgent {
  id: string; businessName: string; city: string; status: 'active' | 'suspended'; screens: number; screensOnline: number
  storageBytes: number; storageLimitBytes: number; createdAt: string; lastActiveAt: string
}
export interface AdminAgentDetail extends AdminAgent { ownerName: string; email: string | null; phone: string | null }
export interface AdminVideo { id: string; title: string; advertiserName: string; status: 'ready' | 'disabled'; createdAt: string }
export interface AdminTotals { agents: number; screens: number; screensOnline: number; storageBytes: number }
