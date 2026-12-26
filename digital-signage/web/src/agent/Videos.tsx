import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { api, type Library, type LibraryVideo, type Screen, type Video } from '../api'
import { useLoad, usePolling, useTitle } from '../hooks'
import { errorText, strings } from '../strings'
import { Confirm, Failed, Field, formatBytes, formatDate, formatLength, Loading, Modal, Notice, Status, useAction } from '../ui'
import { cancelUpload, type Details, precheck, startUpload, useUploads } from './upload'

const t = strings.videos

export const Thumb = ({ video }: { video: Video }) => (
  <span className="thumb">
    {video.thumbUrl && <img src={video.thumbUrl} alt="" loading="lazy" />}
    {video.status !== 'rejected' && video.durationSec !== null && <i>{formatLength(video.durationSec)}</i>}
  </span>
)

export function RunDates({ video: { runFrom, runUntil, runState } }: { video: Video }) {
  const dates = runFrom && runUntil ? t.run.range(formatDate(runFrom), formatDate(runUntil))
    : runUntil ? t.run.until(formatDate(runUntil)) : runFrom ? t.run.from(formatDate(runFrom)) : t.run.always
  return <>{runState !== 'running' && <b className={`tag ${runState}`}>{t.run[runState]}</b>} {dates}</>
}

const why = (v: Video) => t.reject[v.rejectReason ?? '']?.(`${v.width} × ${v.height}`, (v.codec ?? '').toUpperCase()) ?? t.status.rejected

type Open = { kind: 'edit' | 'delete' | 'screens'; video: LibraryVideo } | { kind: 'watch'; title: string; url: string } | { kind: 'upload'; file: File } | null

export function Videos() {
  useTitle(strings.nav.videos)
  const { data, error, reload } = useLoad<Library>('/api/videos')
  const uploads = useUploads()
  const [open, setOpen] = useState<Open>(null)
  const [refused, setRefused] = useState('')
  const watch = useAction()
  const input = useRef<HTMLInputElement>(null)
  const checking = data?.videos.some((v) => v.status === 'checking')
  usePolling(() => void reload(), checking ? 3000 : 20_000)
  const running = uploads.length
  useEffect(() => void reload(), [running, reload]) // an upload just finished
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />

  const { limits, storage } = data
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setRefused('')
    if (!limits.extensions.includes(file.name.split('.').pop()!.toLowerCase())) return setRefused(errorText('type_not_allowed'))
    if (file.size > limits.maxBytes) return setRefused(errorText('file_too_big'))
    const problem = await precheck(file)
    if (problem) return setRefused(t.reject[problem.reason]!(problem.size, ''))
    setOpen({ kind: 'upload', file })
  }
  // Uploads of this page show above with their progress; the row is for ones left over from another visit.
  const videos = data.videos.filter((v) => v.status !== 'uploading' || !uploads.length)
  return (
    <main className="page">
      <div className="head">
        <h1>{strings.nav.videos}</h1>
        <button className="primary" onClick={() => input.current!.click()}>{t.upload}</button>
        <input ref={input} type="file" accept="video/mp4,video/quicktime,.mp4,.mov,.m4v" hidden onChange={(e) => void pick(e)} />
      </div>
      <p className="fine">{t.uploadHint(limits.maxBytes / 1024 ** 2)} {t.storage(formatBytes(storage.usedBytes), formatBytes(storage.limitBytes))}.</p>
      {(refused || watch.error) && <Notice kind="error">{refused || watch.error}</Notice>}

      {uploads.map((u) => (
        <section key={u.key} className="panel sending" aria-label={u.title}>
          <div className="head"><b>{u.title}</b><button className="quiet" onClick={() => cancelUpload(u.key)}>{u.error ? t.remove : strings.common.cancel}</button></div>
          {u.error ? <Notice kind="error">{errorText(u.error)}</Notice> : (
            <>
              <progress max={u.total} value={u.sent} aria-label={t.sending} />
              <p className="fine">{u.state === 'sending' ? `${t.sending} ${Math.floor((u.sent / u.total) * 100)}%. ${t.keepOpen}` : t[u.state]}</p>
            </>
          )}
        </section>
      ))}

      {!videos.length && !uploads.length && <p className="empty">{t.empty}</p>}
      <ul className="library">
        {videos.map((v) => (
          <li key={v.id} className="panel">
            <Thumb video={v} />
            <div className="about">
              <h2>{v.title}</h2>
              <p>{v.advertiserName || t.noAdvertiser}</p>
              {v.status === 'ready' ? (
                <>
                  <p className="fine"><RunDates video={v} /></p>
                  <p className="fine">{v.screens.length ? <>{t.on} {v.screens.map((s, i) => <span key={s.id}>{i > 0 && ', '}<Link to={`/screens/${s.id}`}>{s.name}</Link></span>)}</> : t.unused}</p>
                </>
              ) : <p className={v.status === 'rejected' ? 'why' : 'fine'}>{v.status === 'rejected' ? why(v) : t.status[v.status]}</p>}
              <p className="fine"><span>{t.status[v.status]}</span>{v.status !== 'rejected' && ` · ${formatBytes(v.sizeBytes)}`}</p>
            </div>
            <div className="actions">
              {v.status === 'ready' && <button className={v.screens.length ? '' : 'primary'} onClick={() => setOpen({ kind: 'screens', video: v })}>{t.choose}</button>}
              {v.status === 'ready' && <button disabled={watch.busy} onClick={() => void watch.run(async () =>
                setOpen({ kind: 'watch', title: v.title, url: (await api<{ url: string }>('GET', `/api/videos/${v.id}/link`)).url }))}>{t.watch}</button>}
              {v.status !== 'rejected' && <button onClick={() => setOpen({ kind: 'edit', video: v })}>{strings.common.edit}</button>}
              <button className="danger" onClick={() => setOpen({ kind: 'delete', video: v })}>{strings.common.delete}</button>
            </div>
          </li>
        ))}
      </ul>

      {open?.kind === 'upload' && (
        <DetailsForm title={t.upload} submit={t.start} close={() => setOpen(null)}
          start={{ title: open.file.name.replace(/\.\w+$/, '').slice(0, 120), advertiserName: '', runFrom: null, runUntil: null }}
          save={async (details) => void startUpload(open.file, details)} />
      )}
      {open?.kind === 'edit' && (
        <DetailsForm title={t.editTitle} submit={strings.common.save} close={() => setOpen(null)} start={open.video}
          save={async (details) => { await api('PATCH', `/api/videos/${open.video.id}`, details); await reload() }} />
      )}
      {open?.kind === 'screens' && <ChooseScreens video={open.video} close={() => setOpen(null)} done={reload} />}
      {open?.kind === 'delete' && (
        <Confirm title={t.deleteAsk(open.video.title)} yes={strings.common.delete} danger close={() => setOpen(null)} done={reload} action={() => api('DELETE', `/api/videos/${open.video.id}`)}>
          {open.video.screens.length > 0 && <><p>{t.deleteFrom}</p><ul className="bullets">{open.video.screens.map((s) => <li key={s.id}>{s.name}, {s.areaName}</li>)}</ul></>}
        </Confirm>
      )}
      {open?.kind === 'watch' && (
        <Modal title={open.title} close={() => setOpen(null)}>
          <video className="watch" src={open.url} controls autoPlay playsInline />
          <button onClick={() => setOpen(null)}>{strings.common.close}</button>
        </Modal>
      )}
    </main>
  )
}

function DetailsForm(props: { title: string; submit: string; start: Details; save: (d: Details) => Promise<void>; close: () => void }) {
  const { busy, error, run } = useAction()
  const [title, setTitle] = useState(props.start.title)
  const [advertiserName, setAdvertiser] = useState(props.start.advertiserName)
  const [from, setFrom] = useState(props.start.runFrom ?? '')
  const [until, setUntil] = useState(props.start.runUntil ?? '')
  const badDates = Boolean(from && until && until < from)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!badDates && (await run(() => props.save({ title, advertiserName, runFrom: from || null, runUntil: until || null })))) props.close()
  }
  return (
    <Modal title={props.title} close={props.close}>
      <form onSubmit={submit}>
        <Field label={t.title} value={title} onChange={setTitle} maxLength={120} required />
        <Field label={t.advertiser} hint={t.advertiserHint} value={advertiserName} onChange={setAdvertiser} maxLength={120} />
        <div>
          <div className="pair">
            <Field label={t.from} type="date" value={from} onChange={setFrom} />
            <Field label={t.until} type="date" value={until} onChange={setUntil} />
          </div>
          <small>{t.datesHint}</small>
        </div>
        {(badDates || error) && <Notice kind="error">{badDates ? errorText('bad_dates') : error}</Notice>}
        <div className="actions">
          <button className="primary" disabled={busy || badDates}>{props.submit}</button>
          <button type="button" className="quiet" onClick={props.close}>{strings.common.cancel}</button>
        </div>
      </form>
    </Modal>
  )
}

/** Tick the screens a video plays on, one by one or a whole area at once. */
function ChooseScreens({ video, close, done }: { video: LibraryVideo; close: () => void; done: () => Promise<void> }) {
  const { data, error: loadError } = useLoad<{ screens: Screen[] }>('/api/screens')
  const { busy, error, run } = useAction()
  const [picked, setPicked] = useState(() => new Set(video.screens.map((s) => s.id)))
  const areas = new Map<string, Screen[]>()
  for (const s of data?.screens ?? []) areas.set(s.areaId, [...(areas.get(s.areaId) ?? []), s])
  const pick = (ids: string[], on: boolean) => {
    const next = new Set(picked)
    for (const id of ids) on ? next.add(id) : next.delete(id)
    setPicked(next)
  }
  const save = async () => {
    // Only screens that still exist: one may have been deleted on another device.
    const screenIds = data!.screens.map((s) => s.id).filter((id) => picked.has(id))
    if (!(await run(() => api('PUT', `/api/videos/${video.id}/screens`, { screenIds })))) return
    await done()
    close()
  }
  return (
    <Modal title={t.chooseTitle(video.title)} close={close}>
      {!data ? (loadError ? <Notice kind="error">{errorText(loadError)}</Notice> : <Loading />) : !data.screens.length ? <p>{t.noScreens} <Link to="/screens">{t.addScreens}</Link></p>
        : [...areas.values()].map((own) => (
          <ul key={own[0]!.areaId} className="pick-list">
            <li className="all"><label>
              <input type="checkbox" checked={own.every((s) => picked.has(s.id))} onChange={(e) => pick(own.map((s) => s.id), e.target.checked)} />
              <b>{t.chooseAll(own[0]!.areaName)}</b>
            </label></li>
            {own.map((s) => (
              <li key={s.id}><label>
                <input type="checkbox" checked={picked.has(s.id)} onChange={(e) => pick([s.id], e.target.checked)} />
                <span><b>{s.name}</b>{s.locationNote && <small>{s.locationNote}</small>}</span><Status value={s.status} />
              </label></li>
            ))}
          </ul>
        ))}
      {error && <Notice kind="error">{error}</Notice>}
      <div className="actions">
        {Boolean(data?.screens.length) && <button className="primary" disabled={busy} onClick={() => void save()}>{strings.common.save}</button>}
        <button className="quiet" onClick={close}>{strings.common.cancel}</button>
      </div>
    </Modal>
  )
}
