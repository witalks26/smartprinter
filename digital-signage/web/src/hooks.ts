import { useCallback, useEffect, useRef, useState } from 'react'
import { api, codeOf } from './api'
import { strings } from './strings'

/** Loads a URL and can reload it. A slow old answer never replaces a newer one. */
export function useLoad<T>(url: string | null) {
  const [state, setState] = useState<{ url: string | null; data?: T; error?: string }>({ url })
  const latest = useRef(0)
  const reload = useCallback(async () => {
    if (!url) return
    const mine = ++latest.current
    try {
      const data = await api<T>('GET', url)
      if (mine === latest.current) setState({ url, data })
    } catch (err) {
      // Keep showing what we have when only a refresh failed for lack of a connection.
      if (mine === latest.current) setState((s) => ({ url, data: codeOf(err) === 'network' && s.url === url ? s.data : undefined, error: codeOf(err) }))
    }
  }, [url])
  useEffect(() => {
    void reload()
    return () => void latest.current++
  }, [reload])
  const current = state.url === url
  return { data: current ? state.data : undefined, error: current ? state.error : undefined, reload }
}

/** Calls fn again and again while the page is on screen. */
export function usePolling(fn: () => void, everyMs: number) {
  const latest = useRef(fn)
  latest.current = fn
  useEffect(() => {
    const tick = () => { if (!document.hidden) latest.current() }
    const timer = setInterval(tick, everyMs)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [everyMs])
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · ${strings.appName}`
  }, [title])
}
