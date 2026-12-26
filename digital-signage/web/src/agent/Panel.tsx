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
        <Route index element={<Home />} />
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
function Home() {
  useTitle(n.home)
  const { data, error, reload } = useLoad<Dashboard>('/api/dashboard')
  const list = useLoad<{ screens: Screen[] }>('/api/screens')
  usePolling(() => { void reload(); void list.reload() }, 20_000)
  useEffect(() => { window.scrollTo(0, 0) }, [])
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  const { screens, storage } = data
  const total = screens.online + screens.offline + screens.unpaired
  const offline = list.data?.screens.filter((s) => s.status === 'offline') ?? []
  const steps: [boolean, string][] = [[total > 0, '/screens'], [data.videos > 0, '/videos'], [list.data?.screens.some((s) => s.videoCount > 0) ?? false, '/screens']]
  return (
    <main className="page">
      <h1>{n.home}</h1>
      <ul className="tally">
        {(['online', 'offline', 'unpaired'] as const).map((key) => (
          <li key={key}><Link to="/screens"><b>{screens[key]}</b><span className={`status ${key}`}>{strings.status[key]}</span></Link></li>
        ))}
      </ul>
      {list.data && steps.some(([done]) => !done) && (
        <section className="panel">
          <h2>{h.startTitle}</h2>
          <ol className="todo">{steps.map(([done, to], i) => <li key={i} className={done ? 'done' : ''}>{done ? h.start[i] : <Link to={to}>{h.start[i]}</Link>}</li>)}</ol>
        </section>
      )}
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
        <div><dt>{h.storage}</dt><dd>{h.used(formatBytes(storage.usedBytes), formatBytes(storage.limitBytes))}</dd></div>
      </dl>
    </main>
  )
}
