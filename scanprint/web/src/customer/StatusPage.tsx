import { Link, useParams } from 'react-router'
import type { CustomerOrder } from '../api'
import { useLive, useLoad, useTitle } from '../hooks'
import { strings } from '../strings'
import { Failed, formatTime, Loading, Notice, OrderNumber } from '../ui'

const t = strings.status

export function StatusPage() {
  const { token = '' } = useParams()
  const url = `/api/public/orders/${encodeURIComponent(token)}`
  const { data: order, error, reload } = useLoad<CustomerOrder>(url)
  const missing = error === 'not_found' || error === 'bad_input'
  const connected = useLive(missing ? null : `${url}/events`, reload)
  useTitle(order?.orderNumber ? `${order.orderNumber} · ${t.steps[order.status]}` : 'ScanPrint')
  if (!order && error) return <Failed code={missing ? 'not_found' : error} retry={reload} />
  if (!order) return <Loading />
  if (!order.submitted) {
    return <main className="customer"><Notice>{t.unfinished}</Notice><Link className="button" to={`/s/${order.slug}`}>{order.shopName}</Link></main>
  }
  const rejected = order.status === 'rejected'
  const steps = rejected ? (['received', 'rejected'] as const) : (['received', 'approved', 'printing', 'done'] as const)
  const reached = steps.findIndex((s) => s === order.status)
  const at = (step: string) => order.events.find((e) => e.status === step)?.at
  const failed = order.files.filter((f) => f.status === 'failed')

  return (
    <main className="customer status">
      <header className="shop-head"><h1>{order.shopName}</h1></header>
      <section className="number">
        <h2>{t.yourNumber}</h2>
        <OrderNumber value={order.orderNumber} />
        <p>{t.showNumber}</p>
      </section>
      <p className={`now ${order.status}`} role="status">{t.now[order.status]}</p>
      {rejected && order.rejectReason && <p className="reason"><b>{t.reason}:</b> {t.reasons[order.rejectReason] ?? order.rejectReason}</p>}
      <ol className="steps">
        {steps.map((s, i) => (
          <li key={s} className={i < reached || order.status === 'done' ? 'past' : i === reached ? 'current' : ''} aria-current={i === reached ? 'step' : undefined}>
            <span>{t.steps[s]}</span>{at(s) && <time dateTime={at(s)}>{formatTime(at(s)!)}</time>}
          </li>
        ))}
      </ol>
      {failed.map((f) => <Notice key={f.id} kind="error"><b>{f.name}</b>: {strings.failReasons[f.failReason ?? '']}</Notice>)}
      <section className="summary">
        <p>{[order.customerName, strings.common.copies(order.copies), strings.common.colour[order.colour], strings.common.sides[order.sides], order.paperSize].join(' · ')}</p>
        {order.filesDeleted ? <p>{t.filesDeleted}</p> : (
          <ul>{order.files.filter((f) => f.status !== 'failed').map((f) => <li key={f.id}><span className="file-name">{f.name}</span>{f.status === 'checking' && <small>{t.checking}</small>}</li>)}</ul>
        )}
      </section>
      {!connected && <Notice kind="warn">{t.offline}</Notice>}
      {!order.filesDeleted && <p className="privacy">{strings.upload.privacy}</p>}
      <Link className="button" to={`/s/${order.slug}`}>{t.another}</Link>
    </main>
  )
}
