import { type ReactNode, useEffect } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useNavigate } from 'react-router'
import { api, type Dashboard, type Me, type Screen, setCsrf } from '../api'
import { useLoad, usePolling, useTitle } from '../hooks'
import { errorText, strings } from '../strings'
import { Failed, formatBytes, formatWhen, Loading, NotFound, Notice } from '../ui'
import { Plays } from './Plays'
import { ScreenDetail } from './ScreenDetail'
import { Screens } from './Screens'
import { Settings } from './Settings'
import { useUploads } from './upload'
import { Videos } from './Videos'

const n = strings.nav

export default function Panel() {
  const { data, error, reload } = useLoad<Me>('/api/auth/me')
  const navigate = useNavigate()
  if (error === 'signed_out') return <Navigate to="/signin" replace />
  if (error === 'suspended') return <main className="narrow"><Notice kind="error">{errorText(error)}</Notice></main>
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  setCsrf(data.csrf)
  const signOut = () => void api('POST', '/api/auth/logout').finally(() => navigate('/signin'))
  return (
    <div className="shell">
      <header className="bar"><strong>{data.agent.businessName}</strong><Tabs /></header>
      <Routes>
        <Route index element={<Home name={data.agent.ownerName} />} />
        <Route path="screens" element={<Screens />} />
        <Route path="screens/:id" element={<ScreenDetail />} />
        <Route path="videos" element={<Videos />} />
        <Route path="plays" element={<Plays />} />
        <Route path="settings" element={<Settings me={data} reload={reload} signOut={signOut} />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  )
}

/** Along the bottom on phones, in the header on wide screens. */
function Tabs() {
  const running = useUploads().filter((u) => !u.error).length
  const tabs: [string, string, ReactNode][] = [
    ['/', n.home, <path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z" />],
    ['/screens', n.screens, <path d="M3 5h18v12H3zM9 21h6M12 17v4" />],
    ['/videos', n.videos, <path d="M3 5h18v14H3zM10 9v6l5-3z" />],
    ['/plays', n.plays, <path d="M5 20V11M12 20V4M19 20v-6" />],
    ['/settings', n.settings, <path d="M4 7h9M19 7h1M4 17h1M11 17h9M16 4v6M8 14v6" />],
  ]
  return (
    <nav>
      {tabs.map(([to, label, icon]) => (
        <NavLink key={to} to={to} end={to === '/'}>
          <svg viewBox="0 0 24 24" aria-hidden="true">{icon}</svg>
          <span>{label}{to === '/videos' && running > 0 && <i className="busy" aria-label={strings.videos.sending} />}</span>
        </NavLink>
      ))}
    </nav>
  )
}

const h = strings.home
function Home({ name }: { name: string }) {
  useTitle(n.home)
  const { data, error, reload } = useLoad<Dashboard>('/api/dashboard')
  const list = useLoad<{ screens: Screen[] }>('/api/screens')
  usePolling(() => { void reload(); void list.reload() }, 20_000)
  useEffect(() => { window.scrollTo(0, 0) }, [])
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  const { screens, storage } = data
  const total = screens.online + screens.offline + screens.unpaired
  const offline = list.data?.screens.filter((s) => s.status === 'offline') ?? []
  const done = [total > 0, data.videos > 0, list.data?.screens.some((s) => s.videoCount > 0) ?? false]
  const next = done.indexOf(false)
  const links = ['/screens', '/videos', '/videos']
  return (
    <main className="page">
      <h1>{h.hello(name)}</h1>
      {list.data && next >= 0 && (
        <section className="start">
          <h2>{h.startTitle}</h2>
          <p>{h.startText(done.filter(Boolean).length)}</p>
          <ol>{h.steps.map((step, i) => (
            <li key={i} className={done[i] ? 'done' : i === next ? 'next' : ''}>
              <span className="mark" aria-hidden="true">{done[i] ? '✓' : i + 1}</span>
              <div><b>{step.title}</b><small>{step.text}</small>{i === next && <Link className="button" to={links[i]!}>{step.go}</Link>}</div>
            </li>
          ))}</ol>
        </section>
      )}
      <ul className="tally">
        {(['online', 'offline', 'unpaired'] as const).map((key) => (
          <li key={key}><Link to="/screens"><b>{screens[key]}</b><span className={`status ${key}`}>{strings.status[key]}</span></Link></li>
        ))}
      </ul>
      {screens.online > 0 && !screens.offline && <p className="saved">{h.allGood}</p>}
      {offline.length > 0 && (
        <section className="panel">
          <h2>{h.attention}</h2>
          <ul className="rows">{offline.map((s) => (
            <li key={s.id}><Link to={`/screens/${s.id}`}><b>{s.name}</b><small>{s.areaName}{s.lastSeenAt && ` · ${h.lastSeen(formatWhen(s.lastSeenAt))}`}</small></Link></li>
          ))}</ul>
        </section>
      )}
      <dl className="facts">
        <div><dt>{h.playsToday}</dt><dd>{data.playsToday.toLocaleString('en-IN')}</dd></div>
        <div><dt>{h.videos}</dt><dd>{data.videos}</dd></div>
        <div><dt>{h.storage}</dt><dd>{h.used(formatBytes(storage.usedBytes), formatBytes(storage.limitBytes))}<progress max={storage.limitBytes} value={storage.usedBytes} aria-label={h.storage} /></dd></div>
      </dl>
    </main>
  )
}
