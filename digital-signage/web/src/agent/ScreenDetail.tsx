import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, type Area, type Screen } from '../api'
import { useLoad, usePolling, useTitle } from '../hooks'
import { strings } from '../strings'
import { Choice, Confirm, Failed, Field, formatBytes, formatWhen, Loading, Modal, Notice, Select, Status, Switch, useAction } from '../ui'
import { Playlist } from './Playlist'

const t = strings.screen

export function ScreenDetail() {
  const { id = '' } = useParams()
  const url = `/api/screens/${encodeURIComponent(id)}`
  const { data, error, reload } = useLoad<{ screen: Screen }>(url)
  const [open, setOpen] = useState<'edit' | 'unpair' | 'delete' | null>(null)
  const action = useAction()
  const navigate = useNavigate()
  usePolling(() => void reload(), 10_000)
  useTitle(data?.screen.name ?? strings.nav.screens)
  useEffect(() => { window.scrollTo(0, 0) }, [id])
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  const { screen } = data
  const close = () => setOpen(null)
  const facts: [string, ReactNode][] = [
    [t.playing, screen.nowPlaying ?? t.nothing],
    [t.seen, screen.lastSeenAt ? formatWhen(screen.lastSeenAt) : t.never],
    ...(screen.appVersion ? [[t.version, screen.appVersion] as [string, ReactNode]] : []),
    ...(screen.freeStorageBytes !== null ? [[t.free, formatBytes(screen.freeStorageBytes)] as [string, ReactNode]] : []),
    ...(screen.lastError ? [[t.problem, screen.lastError] as [string, ReactNode]] : []),
  ]
  return (
    <main className="page detail">
      <Link className="back" to="/screens">{strings.common.back}</Link>
      <div className="head">
        <div>
          <h1>{screen.name}</h1>
          <p className="fine">{screen.areaName}{screen.locationNote && ` · ${screen.locationNote}`}</p>
        </div>
        <button className="quiet" onClick={() => setOpen('edit')}>{strings.common.edit}</button>
      </div>
      <Status value={screen.status} />

      {screen.status === 'unpaired' ? (
        <section className="panel pairing">
          <h2>{t.codeTitle}</h2>
          {screen.pairingCode ? (
            <>
              <p className="code" aria-label={screen.pairingCode.split('').join(' ')}>{screen.pairingCode.split('').map((c, i) => <span key={i} aria-hidden="true">{c}</span>)}</p>
              <p>{t.codeText}</p>
              <p className="fine">{t.codeUntil(formatWhen(screen.pairingCodeExpiresAt!))}</p>
            </>
          ) : <p>{t.codeExpired}</p>}
          <button disabled={action.busy} onClick={() => void action.run(async () => { await api('POST', `${url}/pairing-code`); await reload() })}>{t.newCode}</button>
        </section>
      ) : <dl className="facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}

      <Playlist screen={screen} saved={reload} />

      <Switch label={t.sound} checked={!screen.muted} disabled={action.busy}
        onChange={(on) => void action.run(async () => { await api('PATCH', url, { muted: !on }); await reload() })} />
      {action.error && <Notice kind="error">{action.error}</Notice>}
      <div className="actions">
        {screen.status !== 'unpaired' && <button onClick={() => setOpen('unpair')}>{t.unpair}</button>}
        <button className="danger" onClick={() => setOpen('delete')}>{t.delete}</button>
      </div>

      {open === 'edit' && <EditScreen screen={screen} close={close} done={reload} />}
      {open === 'unpair' && <Confirm title={t.unpairAsk} yes={t.unpair} danger close={close} done={reload} action={() => api('POST', `${url}/unpair`)} />}
      {open === 'delete' && <Confirm title={t.deleteAsk(screen.name)} yes={t.delete} danger close={close} done={() => navigate('/screens')} action={() => api('DELETE', url)} />}
    </main>
  )
}

function EditScreen({ screen, close, done }: { screen: Screen; close: () => void; done: () => void }) {
  const s = strings.screens
  const { data } = useLoad<{ areas: Area[] }>('/api/areas')
  const { busy, error, run } = useAction()
  const [name, setName] = useState(screen.name)
  const [locationNote, setLocationNote] = useState(screen.locationNote)
  const [orientation, setOrientation] = useState(screen.orientation)
  const [areaId, setAreaId] = useState(screen.areaId)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!(await run(() => api('PATCH', `/api/screens/${screen.id}`, { name, locationNote, orientation, areaId })))) return
    done()
    close()
  }
  return (
    <Modal title={screen.name} close={close}>
      <form onSubmit={submit}>
        <Field label={s.name} value={name} onChange={setName} maxLength={80} required />
        <Field label={s.location} value={locationNote} onChange={setLocationNote} maxLength={200} />
        <Select label={s.area} value={areaId} onChange={setAreaId}
          options={(data?.areas ?? [{ id: screen.areaId, name: screen.areaName }]).map((a) => ({ value: a.id, label: a.name }))} />
        <Choice label={s.orientation} value={orientation} onChange={setOrientation}
          options={[{ value: 'landscape', label: s.orientations.landscape }, { value: 'portrait', label: s.orientations.portrait }]} />
        {error && <Notice kind="error">{error}</Notice>}
        <div className="actions">
          <button className="primary" disabled={busy}>{strings.common.save}</button>
          <button type="button" className="quiet" onClick={close}>{strings.common.cancel}</button>
        </div>
      </form>
    </Modal>
  )
}
