import { useCallback, useEffect, useRef, useState } from 'react'
import { api, codeOf } from './api'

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

const POLL_MS = 10_000
/** Calls onChange when the server says something changed, or every 10 seconds while that link is down. */
export function useLive(url: string | null, onChange: () => void) {
  const [connected, setConnected] = useState(true)
  const callback = useRef(onChange)
  callback.current = onChange
  useEffect(() => {
    if (!url) return
    let source: EventSource
    const open = () => {
      source = new EventSource(url)
      source.onopen = () => setConnected(true)
      source.onerror = () => setConnected(false)
      source.onmessage = () => callback.current()
    }
    open()
    const poll = setInterval(() => {
      if (source.readyState === EventSource.OPEN) return
      callback.current()
      // The browser reconnects by itself unless the server refused, for example while suspended.
      if (source.readyState === EventSource.CLOSED) open()
    }, POLL_MS)
    return () => {
      clearInterval(poll)
      source.close()
    }
  }, [url])
  return connected
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title
  }, [title])
}
