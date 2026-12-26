import { type FormEvent, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, type Area, type Screen } from '../api'
import { useLoad, usePolling, useTitle } from '../hooks'
import { strings } from '../strings'
import { Choice, Confirm, Failed, Field, Loading, Modal, Notice, Status, useAction } from '../ui'

const t = strings.screens
type Open = { kind: 'area'; area?: Area } | { kind: 'delete'; area: Area } | { kind: 'screen'; area: Area } | null

export function Screens() {
  useTitle(strings.nav.screens)
  const areas = useLoad<{ areas: Area[] }>('/api/areas')
  const screens = useLoad<{ screens: Screen[] }>('/api/screens')
  const [open, setOpen] = useState<Open>(null)
  const reload = () => { void areas.reload(); void screens.reload() }
  usePolling(reload, 15_000)
  const error = areas.error ?? screens.error
  if (!areas.data || !screens.data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  const close = () => setOpen(null)
  return (
    <main className="page">
      <div className="head">
        <h1>{strings.nav.screens}</h1>
        <button className={areas.data.areas.length ? '' : 'primary'} onClick={() => setOpen({ kind: 'area' })}>{t.addArea}</button>
      </div>
      {!areas.data.areas.length && <p className="empty">{t.empty}</p>}
      <div className="areas">{areas.data.areas.map((area) => {
        const own = screens.data!.screens.filter((s) => s.areaId === area.id)
        return (
          <section key={area.id} className="panel" aria-label={area.name}>
            <div className="head">
              <h2>{area.name}</h2>
              <button className="quiet" onClick={() => setOpen({ kind: 'area', area })}>{strings.common.edit}</button>
            </div>
            {own.length ? <ul className="rows">{own.map((s) => <ScreenRow key={s.id} screen={s} />)}</ul> : <p className="fine">{t.noScreens}</p>}
            <button onClick={() => setOpen({ kind: 'screen', area })}>{t.addScreen}</button>
          </section>
        )
      })}</div>
      {open?.kind === 'area' && <AreaForm area={open.area} close={close} done={reload} remove={() => setOpen({ kind: 'delete', area: open.area! })} />}
      {open?.kind === 'delete' && (
        <Confirm title={t.deleteAreaAsk(open.area.name)} yes={t.deleteArea} danger close={close} done={reload} action={() => api('DELETE', `/api/areas/${open.area.id}`)} />
      )}
      {open?.kind === 'screen' && <ScreenForm area={open.area} close={close} />}
    </main>
  )
}

const ScreenRow = ({ screen: s }: { screen: Screen }) => (
  <li>
    <Link to={`/screens/${s.id}`}>
      <b>{s.name}</b>
      <Status value={s.status} />
      <small>
        {s.nowPlaying ? t.playing(s.nowPlaying) : s.videoCount ? strings.common.videos(s.videoCount) : t.noVideos}
        {s.locationNote && ` · ${s.locationNote}`}
      </small>
      {s.pairingCode && <span className="code small">{s.pairingCode}</span>}
    </Link>
  </li>
)

function AreaForm({ area, close, done, remove }: { area?: Area; close: () => void; done: () => void; remove: () => void }) {
  const { busy, error, run } = useAction()
  const [name, setName] = useState(area?.name ?? '')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!(await run(() => (area ? api('PATCH', `/api/areas/${area.id}`, { name }) : api('POST', '/api/areas', { name }))))) return
    done()
    close()
  }
  return (
    <Modal title={area ? t.renameArea : t.addArea} close={close}>
      <form onSubmit={submit}>
        <Field label={t.areaName} hint={t.areaHint} value={name} onChange={setName} maxLength={80} required />
        {error && <Notice kind="error">{error}</Notice>}
        <div className="actions">
          <button className="primary" disabled={busy}>{area ? strings.common.save : t.addArea}</button>
          <button type="button" className="quiet" onClick={close}>{strings.common.cancel}</button>
          {area && <button type="button" className="danger" onClick={remove}>{t.deleteArea}</button>}
        </div>
      </form>
    </Modal>
  )
}

function ScreenForm({ area, close }: { area: Area; close: () => void }) {
  const navigate = useNavigate()
  const { busy, error, run } = useAction()
  const [name, setName] = useState('')
  const [locationNote, setLocationNote] = useState('')
  const [orientation, setOrientation] = useState<Screen['orientation']>('landscape')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run(async () => {
      const { screen } = await api<{ screen: Screen }>('POST', '/api/screens', { areaId: area.id, name, locationNote, orientation })
      navigate(`/screens/${screen.id}`) // straight to its pairing code
    })
  }
  return (
    <Modal title={t.addScreenTo(area.name)} close={close}>
      <form onSubmit={submit}>
        <Field label={t.name} hint={t.nameHint} value={name} onChange={setName} maxLength={80} required />
        <Field label={t.location} hint={t.locationHint} value={locationNote} onChange={setLocationNote} maxLength={200} />
        <Choice label={t.orientation} value={orientation} onChange={setOrientation}
          options={[{ value: 'landscape', label: t.orientations.landscape }, { value: 'portrait', label: t.orientations.portrait }]} />
        {error && <Notice kind="error">{error}</Notice>}
        <div className="actions">
          <button className="primary" disabled={busy}>{t.addScreen}</button>
          <button type="button" className="quiet" onClick={close}>{strings.common.cancel}</button>
        </div>
      </form>
    </Modal>
  )
}
