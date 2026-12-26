import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { api, type Library, type Screen, type Video } from '../api'
import { useLoad } from '../hooks'
import { strings } from '../strings'
import { Confirm, formatLength, Loading, Modal, Notice, useAction } from '../ui'
import { RunDates, Thumb } from './Videos'

const t = strings.screen

/** The ordered list of one screen. Changes stay on this page until they are saved. */
export function Playlist({ screen, saved }: { screen: Screen; saved: () => void }) {
  const url = `/api/screens/${screen.id}/playlist`
  const { data, error: loadError, reload } = useLoad<{ videos: Video[] }>(url)
  const [draft, setDraft] = useState<Video[] | null>(null)
  const [message, setMessage] = useState('')
  const [open, setOpen] = useState<'add' | 'apply' | null>(null)
  const { busy, error, run } = useAction()
  const list = useRef<HTMLOListElement>(null)
  const dragging = useRef<string | null>(null)
  useEffect(() => {
    if (!draft) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [draft])
  if (!data) return loadError ? <Notice kind="error">{strings.errors[loadError]}</Notice> : <Loading />

  const videos = draft ?? data.videos
  const videoIds = videos.map((v) => v.id)
  const change = (next: Video[]) => {
    setMessage('')
    setDraft(next)
  }
  const move = (id: string, to: number) => {
    const from = videoIds.indexOf(id)
    if (to < 0 || to >= videos.length || to === from) return
    const next = [...videos]
    next.splice(to, 0, ...next.splice(from, 1))
    change(next)
  }
  const store = async (text: string) => {
    await reload()
    setDraft(null)
    setMessage(text)
    saved()
  }
  const save = () => run(async () => {
    await api('PUT', url, { videoIds })
    await store(t.savedList)
  })

  // Pointer events, because phones do not support HTML drag and drop.
  const drag = (id: string) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      dragging.current = id
    },
    onPointerMove: (e: PointerEvent) => {
      if (dragging.current !== id) return
      const rows = [...list.current!.children].map((row) => row.getBoundingClientRect())
      const from = videoIds.indexOf(id)
      // Moves once the finger passes the middle of a neighbour.
      const to = rows.findIndex((r, i) => (i < from ? e.clientY < r.top + r.height / 2 : i > from && e.clientY > r.top + r.height / 2 && (!rows[i + 1] || e.clientY < rows[i + 1]!.top + rows[i + 1]!.height / 2)))
      if (to >= 0) move(id, to)
    },
    onPointerUp: () => { dragging.current = null },
    onPointerCancel: () => { dragging.current = null },
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
      if (!step) return
      e.preventDefault()
      move(id, videoIds.indexOf(id) + step)
    },
  })

  const running = videos.filter((v) => v.status === 'ready' && v.runState === 'running')
  return (
    <section className="panel playlist" aria-labelledby="playlist">
      <h2 id="playlist">{t.playlist}</h2>
      <p className="fine">{videos.length ? `${t.loop(running.length, formatLength(running.reduce((sum, v) => sum + (v.durationSec ?? 0), 0)))}. ${t.playlistText}` : t.playlistEmpty}</p>
      <ol ref={list}>
        {videos.map((v) => (
          <li key={v.id} className={running.includes(v) ? '' : 'idle'}>
            <button className="grip" aria-label={t.move(v.title)} {...drag(v.id)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8h14M5 12h14M5 16h14" /></svg></button>
            <Thumb video={v} />
            <div>
              <b>{v.title}</b>
              <small>{v.advertiserName || strings.videos.noAdvertiser}</small>
              <small>{v.status === 'disabled' ? strings.videos.status.disabled : <RunDates video={v} />}</small>
            </div>
            <button className="quiet remove" aria-label={t.remove(v.title)} onClick={() => change(videos.filter((x) => x !== v))}>×</button>
          </li>
        ))}
      </ol>
      <button className={videos.length ? '' : 'primary'} onClick={() => setOpen('add')}>{t.addVideos}</button>
      {error && <Notice kind="error">{error}</Notice>}
      {draft ? (
        <div className="unsaved" role="status">
          <p>{t.unsaved}</p>
          <div className="actions">
            <button className="primary" disabled={busy} onClick={() => void save()}>{t.saveList}</button>
            <button className="quiet" disabled={busy} onClick={() => setDraft(null)}>{t.undo}</button>
          </div>
        </div>
      ) : message && <p className="saved" role="status">{message}</p>}
      {videos.length > 0 && <button className="quiet" disabled={busy} onClick={() => setOpen('apply')}>{t.applyArea}</button>}

      {open === 'add' && <AddVideos taken={videoIds} close={() => setOpen(null)} add={(more) => { change([...videos, ...more]); setOpen(null) }} />}
      {open === 'apply' && (
        <Confirm title={t.applyAsk(screen.areaName)} yes={t.apply} close={() => setOpen(null)}
          action={async () => {
            const { screens } = await api<{ screens: number }>('PUT', `/api/areas/${screen.areaId}/playlist`, { videoIds })
            await store(t.applied(screens))
          }} />
      )}
    </section>
  )
}

function AddVideos({ taken, close, add }: { taken: string[]; close: () => void; add: (videos: Video[]) => void }) {
  const { data, error } = useLoad<Library>('/api/videos')
  const [picked, setPicked] = useState<Video[]>([])
  const ready = data?.videos.filter((v) => v.status === 'ready') ?? []
  const free = ready.filter((v) => !taken.includes(v.id))
  return (
    <Modal title={t.addVideos} close={close}>
      {!data ? (error ? <Notice kind="error">{strings.errors[error]}</Notice> : <Loading />) : free.length ? (
        <ul className="pick-list">{free.map((v) => (
          <li key={v.id}>
            <label>
              <input type="checkbox" checked={picked.includes(v)} onChange={(e) => setPicked(e.target.checked ? [...picked, v] : picked.filter((x) => x !== v))} />
              <Thumb video={v} />
              <span><b>{v.title}</b><small>{v.advertiserName || strings.videos.noAdvertiser}</small><small><RunDates video={v} /></small></span>
            </label>
          </li>
        ))}</ul>
      ) : <p>{ready.length ? t.allAdded : t.noneReady} {!ready.length && <Link to="/videos">{t.upload}</Link>}</p>}
      <div className="actions">
        {free.length > 0 && <button className="primary" disabled={!picked.length} onClick={() => add(picked)}>{t.addCount(picked.length)}</button>}
        <button className="quiet" onClick={close}>{strings.common.cancel}</button>
      </div>
    </Modal>
  )
}
