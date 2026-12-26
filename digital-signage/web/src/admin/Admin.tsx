import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import { Link, Route, Routes, useParams } from 'react-router'
import { type AdminAgent, type AdminAgentDetail, type AdminTotals, type AdminVideo, api, setCsrf } from '../api'
import { useLoad, useTitle } from '../hooks'
import { strings } from '../strings'
import { Confirm, Failed, Field, formatBytes, formatDate, Loading, Notice, useAction } from '../ui'

const t = strings.admin

export default function Admin() {
  useTitle(t.title)
  return (
    <Routes>
      <Route index element={<Agents />} />
      <Route path="agents/:id" element={<AgentDetail />} />
    </Routes>
  )
}

function SignIn({ done }: { done: () => void }) {
  const { busy, error, run } = useAction()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (await run(() => api('POST', '/api/admin/login', { email, password }))) done()
  }
  return (
    <main className="narrow">
      <p className="brand">{strings.appName}</p>
      <h1>{t.title}</h1>
      <form onSubmit={submit}>
        <Field label={t.email} value={email} onChange={setEmail} type="email" autoComplete="username" required />
        <Field label={strings.account.password} value={password} onChange={setPassword} type="password" autoComplete="current-password" required />
        {error && <Notice kind="error">{error}</Notice>}
        <button className="primary big" disabled={busy}>{strings.account.signIn}</button>
      </form>
    </main>
  )
}

const State = ({ value }: { value: AdminAgent['status'] }) => <span className={`status ${value === 'active' ? 'online' : 'offline'}`}>{t.states[value]}</span>

const Bar = ({ reload }: { reload: () => void }) => (
  <header className="bar admin-bar">
    <strong><Link to="/admin">{t.title}</Link></strong>
    <button className="quiet" onClick={() => void api('POST', '/api/admin/logout').finally(reload)}>{strings.account.signOut}</button>
  </header>
)

function Agents() {
  const { data, error, reload } = useLoad<{ csrf: string; agents: AdminAgent[] }>('/api/admin/agents')
  const totals = useLoad<AdminTotals>(data ? '/api/admin/totals' : null).data
  if (error === 'signed_out') return <SignIn done={reload} />
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  setCsrf(data.csrf)
  return (
    <div className="shell">
      <Bar reload={reload} />
      <main className="page">
        <h1>{t.agents}</h1>
        {totals && (
          <dl className="facts">
            <div><dt>{t.agents}</dt><dd>{totals.agents}</dd></div>
            <div><dt>{t.screens}</dt><dd>{totals.screens} ({totals.screensOnline} {t.online.toLowerCase()})</dd></div>
            <div><dt>{t.storage}</dt><dd>{formatBytes(totals.storageBytes)}</dd></div>
          </dl>
        )}
        {!data.agents.length ? <p className="empty">{t.none}</p> : (
          <table className="stack">
            <thead><tr>{[t.name, t.city, t.status, t.screens, t.storage, t.lastActive].map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{data.agents.map((a) => (
              <tr key={a.id}>
                <td><Link to={`/admin/agents/${a.id}`}>{a.businessName}</Link></td><td data-label={t.city}>{a.city}</td>
                <td data-label={t.status}><State value={a.status} /></td><td data-label={t.screens} className="num">{a.screens}</td>
                <td data-label={t.storage} className="num">{formatBytes(a.storageBytes)}</td><td data-label={t.lastActive}>{formatDate(a.lastActiveAt)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </main>
    </div>
  )
}

function AgentDetail() {
  const { id = '' } = useParams()
  const url = `/api/admin/agents/${encodeURIComponent(id)}`
  const { data, error, reload } = useLoad<{ csrf: string; agent: AdminAgentDetail; videos: AdminVideo[] }>(url)
  const action = useAction()
  const [resetLink, setResetLink] = useState('')
  const [asking, setAsking] = useState(false)
  const [limit, setLimit] = useState('')
  const stored = data?.agent.storageLimitBytes
  useEffect(() => { if (stored) setLimit(String(Math.round(stored / 1024 ** 3))) }, [stored])
  if (error === 'signed_out') return <SignIn done={reload} />
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  setCsrf(data.csrf)
  const { agent, videos } = data
  const post = (path: string, body?: object) => action.run(async () => {
    await api('POST', path, body ?? {})
    await reload()
  })
  const rows: [string, ReactNode][] = [
    [t.status, <State value={agent.status} />], [t.owner, agent.ownerName], [t.contact, agent.email ?? agent.phone], [t.city, agent.city],
    [t.screens, `${agent.screens} (${agent.screensOnline} ${t.online.toLowerCase()})`], [t.storage, strings.home.used(formatBytes(agent.storageBytes), formatBytes(agent.storageLimitBytes))],
    [t.joined, formatDate(agent.createdAt)], [t.lastActive, formatDate(agent.lastActiveAt)],
  ]
  return (
    <div className="shell">
      <Bar reload={reload} />
      <main className="page">
        <Link to="/admin">{strings.common.back}</Link>
        <h1>{agent.businessName}</h1>
        <dl className="facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {action.error && <Notice kind="error">{action.error}</Notice>}
        <div className="actions">
          {agent.status === 'suspended'
            ? <button className="primary" disabled={action.busy} onClick={() => void post(`${url}/restore`)}>{t.restore}</button>
            : <button className="danger" disabled={action.busy} onClick={() => setAsking(true)}>{t.suspend}</button>}
          <button disabled={action.busy} onClick={() => void action.run(async () => setResetLink((await api<{ link: string }>('POST', `${url}/reset-link`, {})).link))}>{t.resetLink}</button>
        </div>
        {resetLink && <Notice>{t.resetLinkText}<input readOnly aria-label={t.resetLink} value={resetLink} onFocus={(e) => e.target.select()} /></Notice>}
        <form className="inline" onSubmit={(e) => { e.preventDefault(); void post(`${url}/storage-limit`, { gigabytes: Number(limit) }) }}>
          <Field label={t.limit} type="number" min="1" max="10000" value={limit} onChange={setLimit} required />
          <button disabled={action.busy}>{strings.common.save}</button>
        </form>
        <section className="panel">
          <h2>{t.videos}</h2>
          {!videos.length && <p className="fine">{t.noVideos}</p>}
          <ul className="rows">{videos.map((v) => (
            <li key={v.id} className="with-button">
              <span><b>{v.title}</b><small>{v.advertiserName || strings.videos.noAdvertiser}{v.status === 'disabled' && ` · ${t.disabled}`}</small></span>
              <button disabled={action.busy} onClick={() => void post(`/api/admin/videos/${v.id}/${v.status === 'ready' ? 'disable' : 'enable'}`)}>{v.status === 'ready' ? t.disable : t.enable}</button>
            </li>
          ))}</ul>
        </section>
        {asking && <Confirm title={t.suspendAsk} yes={t.suspend} danger close={() => setAsking(false)} done={reload} action={() => api('POST', `${url}/suspend`, {})} />}
      </main>
    </div>
  )
}
