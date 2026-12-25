import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, type OrderList, type ShopOrder, type Status } from '../api'
import { useLoad } from '../hooks'
import { errorText, strings } from '../strings'
import { Notice } from '../ui'
import { useShop } from './Dashboard'
import { OrderDetail } from './OrderDetail'

const t = strings.shop
const TABS: Status[] = ['received', 'approved', 'printing', 'done', 'rejected']

function ago(iso: string) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (minutes < 1) return t.ago.now
  if (minutes < 60) return t.ago.min(minutes)
  return minutes < 48 * 60 ? t.ago.hour(Math.floor(minutes / 60)) : t.ago.day(Math.floor(minutes / 1440))
}

export function Orders() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { changes } = useShop()
  const [tab, setTab] = useState<Status>('received')
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [extra, setExtra] = useState<ShopOrder[]>([])
  const [more, setMore] = useState<boolean | null>(null)
  const url = `/api/shop/orders?${new URLSearchParams(q ? { q } : { status: tab })}`
  const { data, error, reload } = useLoad<OrderList>(url)
  const [, tick] = useState(0)

  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 250)
    return () => clearTimeout(timer)
  }, [typed])
  useEffect(() => {
    setExtra([])
    setMore(null)
    if (changes) void reload()
  }, [url, changes])
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000) // keeps "5 min ago" right
    return () => clearInterval(timer)
  }, [])

  const orders = [...(data?.orders ?? []), ...extra.filter((e) => !data?.orders.some((o) => o.id === e.id))]
  const loadMore = async () => {
    const next = await api<OrderList>('GET', `${url}&offset=${orders.length}`).catch(() => null)
    if (!next) return
    setExtra([...extra, ...next.orders])
    setMore(next.more)
  }

  return (
    <main className={`orders ${id ? 'with-detail' : ''}`}>
      <section className="list">
        <div className="tools">
          <p title={t.todayHint}>{data && t.today(data.today.orders, data.today.pages)}</p>
          <input type="search" aria-label={t.search} placeholder={t.search} value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={60} />
        </div>
        <div className="tabs" role="group" aria-label={t.orders}>
          {TABS.map((s) => (
            <button key={s} aria-pressed={!q && s === tab} onClick={() => { setTab(s); setTyped(''); setQ('') }}>
              {t.tabs[s]} <span>{data?.counts[s] ?? ''}</span>
            </button>
          ))}
        </div>
        {q && <h2 className="fine">{t.results(q)}</h2>}
        {error && <Notice kind="error">{errorText(error)}</Notice>}
        {data && !orders.length && (
          <div className="empty">
            <p>{q ? t.noResults : t.empty[tab as keyof typeof t.empty]}</p>
            {!q && tab === 'received' && Object.values(data.counts).every((n) => n === 0) && <Link className="button" to="/dashboard/poster">{t.firstTime}</Link>}
          </div>
        )}
        <ul>{orders.map((o) => (
          <li key={o.id}>
            <Link to={`/dashboard/orders/${o.id}`} aria-current={o.id === id ? 'true' : undefined}>
              <b className="no">{o.orderNumber}</b>
              <span className="who">{o.customerName}</span>
              <time dateTime={o.submittedAt}>{ago(o.submittedAt)}</time>
              <span className="what">
                {strings.common.files(o.fileCount)}, {strings.common.pages(o.totalPages, o.pagesUnknown)} · <b className={o.colour}>{strings.common.colour[o.colour]}</b> · {strings.common.copies(o.copies)} · {strings.common.sides[o.sides]} · {o.paperSize}
              </span>
              {o.note && <span className="note">{o.note}</span>}
              {(q || o.filesDeleted) && <span className="tags">{q && <i>{t.tabs[o.status]}</i>}{o.filesDeleted && <i>{t.filesDeleted}</i>}</span>}
            </Link>
          </li>
        ))}</ul>
        {(more ?? data?.more) && <button onClick={loadMore}>{t.loadMore}</button>}
      </section>
      <section className="detail">
        {id ? <OrderDetail key={id} id={id} changes={changes} close={() => navigate('/dashboard')} /> : <p className="pick-one">{t.pick}</p>}
      </section>
    </main>
  )
}
