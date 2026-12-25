import { type FormEvent, useRef, useState } from 'react'
import { Link, Route, Routes, useParams } from 'react-router'
import { type AdminShop, type AdminShopDetail, api, setCsrf } from '../api'
import { useLoad, useTitle } from '../hooks'
import { strings } from '../strings'
import { Failed, Field, formatBytes, formatDate, Loading, Notice, useAction } from '../ui'

const t = strings.admin

export default function Admin() {
  useTitle(t.signInTitle)
  return (
    <Routes>
      <Route index element={<Shops />} />
      <Route path="shops/:id" element={<ShopDetail />} />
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
      <h1>{t.signInTitle}</h1>
      <form onSubmit={submit}>
        <Field label={t.email} value={email} onChange={setEmail} type="email" autoComplete="username" required />
        <Field label={strings.account.password} value={password} onChange={setPassword} type="password" autoComplete="current-password" required />
        {error && <Notice kind="error">{error}</Notice>}
        <button className="primary big" disabled={busy}>{strings.account.signIn}</button>
      </form>
    </main>
  )
}

const State = ({ value }: { value: AdminShop['state'] }) => <span className={`state-tag ${value}`}>{t.states[value]}</span>

function Bar({ reload }: { reload: () => void }) {
  return (
    <header className="bar">
      <strong><Link to="/admin">{t.signInTitle}</Link></strong>
      <button className="quiet" onClick={() => void api('POST', '/api/admin/logout').finally(reload)}>{strings.shop.signOut}</button>
    </header>
  )
}

function Shops() {
  const { data, error, reload } = useLoad<{ csrf: string; shops: AdminShop[]; totals: { shops: number; ordersToday: number; storageBytes: number } }>('/api/admin/shops')
  if (error === 'signed_out') return <SignIn done={reload} />
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  setCsrf(data.csrf)
  return (
    <div className="shell">
      <Bar reload={reload} />
      <main className="admin">
        <dl className="specs">
          <div><dt>{t.shops}</dt><dd>{data.totals.shops}</dd></div>
          <div><dt>{t.ordersToday}</dt><dd>{data.totals.ordersToday}</dd></div>
          <div><dt>{t.storage}</dt><dd>{formatBytes(data.totals.storageBytes)}</dd></div>
        </dl>
        {!data.shops.length ? <p className="empty">{t.none}</p> : (
          <div className="scroll">
            <table>
              <thead><tr>{[t.name, t.city, t.joined, t.state, t.week, t.storage, t.lastActive].map((h) => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>{data.shops.map((s) => (
                <tr key={s.id}>
                  <td><Link to={`/admin/shops/${s.id}`}>{s.name}</Link></td><td>{s.city}</td><td>{formatDate(s.createdAt)}</td>
                  <td><State value={s.state} /></td><td className="num">{s.weekOrders}</td><td className="num">{formatBytes(s.storageBytes)}</td><td>{formatDate(s.lastActiveAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  )
}

function ShopDetail() {
  const { id = '' } = useParams()
  const { data, error, reload } = useLoad<{ csrf: string; shop: AdminShopDetail }>(`/api/admin/shops/${encodeURIComponent(id)}`)
  const action = useAction()
  const [resetLink, setResetLink] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  if (error === 'signed_out') return <SignIn done={reload} />
  if (!data) return error ? <Failed code={error} retry={reload} /> : <Loading />
  setCsrf(data.csrf)
  const { shop } = data
  const suspend = (suspended: boolean) => {
    dialog.current?.close()
    void action.run(async () => {
      await api('POST', `/api/admin/shops/${id}/suspended`, { suspended })
      await reload()
    })
  }
  const rows: [string, React.ReactNode][] = [
    [t.state, <State value={shop.state} />], [t.owner, shop.ownerName], [t.contact, shop.email ?? shop.phone],
    [t.area, `${shop.area}, ${shop.city}`], [t.page, <a href={shop.url}>{shop.url}</a>], [t.joined, formatDate(shop.createdAt)],
    [t.lastActive, formatDate(shop.lastActiveAt)], [t.week, shop.weekOrders], [t.allOrders, shop.allOrders],
    [t.storage, formatBytes(shop.storageBytes)], [t.retention, strings.settings.retentionHours[shop.retentionHours]],
  ]
  return (
    <div className="shell">
      <Bar reload={reload} />
      <main className="narrow">
        <Link to="/admin">{strings.common.back}</Link>
        <h1>{shop.name}</h1>
        <dl className="facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {action.error && <Notice kind="error">{action.error}</Notice>}
        <div className="actions">
          {shop.state === 'suspended'
            ? <button className="primary" disabled={action.busy} onClick={() => suspend(false)}>{t.restore}</button>
            : <button className="danger" disabled={action.busy} onClick={() => dialog.current?.showModal()}>{t.suspend}</button>}
          <button disabled={action.busy} onClick={() => void action.run(async () => setResetLink((await api<{ link: string }>('POST', `/api/admin/shops/${id}/reset-link`)).link))}>{t.resetLink}</button>
        </div>
        {resetLink && <Notice>{t.resetLinkText}<input readOnly aria-label={t.resetLink} value={resetLink} onFocus={(e) => e.target.select()} /></Notice>}
        <dialog ref={dialog} aria-labelledby="suspend">
          <p id="suspend">{t.suspendAsk}</p>
          <button className="danger" onClick={() => suspend(true)}>{t.suspend}</button>
          <button className="quiet" onClick={() => dialog.current?.close()}>{t.cancel}</button>
        </dialog>
      </main>
    </div>
  )
}
