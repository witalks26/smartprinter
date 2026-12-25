import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import type { ShopPage } from '../api'
import { useLoad, useTitle } from '../hooks'
import { errorText, strings } from '../strings'
import { Choice, Failed, Field, formatBytes, Loading, Notice } from '../ui'
import { recentOrders, rememberOrder } from './recent'
import { type OrderOptions, type SendItem, Sending } from './sending'

const t = strings.upload
const MB = 1024 * 1024
// Listing JPEG but not HEIC makes iPhones convert their photos.
const accept = (shop: ShopPage) => ['image/jpeg', 'image/png', 'application/pdf', ...shop.extensions.map((e) => `.${e}`)].join(',')

export function UploadPage() {
  const { slug = '' } = useParams()
  const { data: shop, error, reload } = useLoad<ShopPage>(`/api/public/shops/${encodeURIComponent(slug)}`)
  useTitle(shop?.name ?? 'ScanPrint')
  if (error) return <Failed code={error} retry={reload} />
  if (!shop) return <Loading />
  if (shop.state === 'suspended') return <Closed title={t.suspendedTitle} text={t.suspendedText} />
  return (
    <main className="customer">
      <header className="shop-head"><span>{t.sendTo}</span><h1>{shop.name}</h1></header>
      {shop.state === 'paused' ? <Closed title={t.pausedTitle} text={t.pausedText(shop.name)} /> : <OrderForm shop={shop} />}
      <Recent slug={shop.slug} />
    </main>
  )
}

const Closed = ({ title, text }: { title: string; text: string }) => (
  <section className="closed"><h2>{title}</h2><p>{text}</p></section>
)

function Recent({ slug }: { slug: string }) {
  const orders = recentOrders().filter((o) => o.slug === slug)
  if (!orders.length) return null
  return (
    <section className="recent">
      <h2>{t.recent}</h2>
      <ul>{orders.map((o) => (
        <li key={o.token}><Link to={`/o/${o.token}`}><b>{o.orderNumber}</b> <span>{new Date(o.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></Link></li>
      ))}</ul>
    </section>
  )
}

/** Why a file cannot go in, checked before any data is used. The server checks everything again. */
function problemWith(file: File, shop: ShopPage) {
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase()
  if (!ext || !shop.extensions.includes(ext)) return t.wrongType(file.name)
  if (file.size > shop.limits.maxFileBytes) return t.fileTooBig(file.name, shop.limits.maxFileBytes / MB)
  if (!file.size) return t.fileEmpty(file.name)
  return null
}

function OrderForm({ shop }: { shop: ShopPage }) {
  const { limits } = shop
  const navigate = useNavigate()
  const nextKey = useRef(1)
  const [files, setFiles] = useState<{ key: number; file: File }[]>([])
  const [options, setOptions] = useState<OrderOptions>({
    customerName: '', note: '', copies: 1, colour: 'bw', sides: 'single',
    paperSize: shop.paperSizes.includes('A4') ? 'A4' : shop.paperSizes[0]!,
  })
  const [problems, setProblems] = useState<string[]>([])
  const [items, setItems] = useState<SendItem[] | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const sending = useRef<Sending | null>(null)
  const set = <K extends keyof OrderOptions>(key: K, value: OrderOptions[K]) => setOptions((o) => ({ ...o, [key]: value }))

  useEffect(() => () => sending.current?.stop(), [])
  useEffect(() => {
    if (!items) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [items !== null])

  const add = (e: ChangeEvent<HTMLInputElement>) => {
    const found: string[] = []
    const next = [...files]
    let total = files.reduce((sum, f) => sum + f.file.size, 0)
    for (const file of Array.from(e.target.files ?? [])) {
      const problem = problemWith(file, shop)
      if (problem) found.push(problem)
      else if (next.length >= limits.maxFiles) found.push(t.tooMany(limits.maxFiles))
      else if (total + file.size > limits.maxOrderBytes) found.push(t.totalTooBig(limits.maxOrderBytes / MB))
      else {
        next.push({ key: nextKey.current++, file })
        total += file.size
      }
    }
    setFiles(next)
    setProblems([...new Set(found)])
    e.target.value = '' // so the same file can be picked again
  }

  const send = (e: FormEvent) => {
    e.preventDefault()
    const missing = [!files.length && t.needFiles, !options.customerName.trim() && t.needName].filter((m) => m !== false)
    setProblems(missing)
    if (missing.length) return
    const start: SendItem[] = files.map((f) => ({ ...f, state: 'waiting', progress: 0 }))
    setItems(start.map((i) => ({ ...i })))
    setFailure(null)
    sending.current = new Sending(shop.slug, { ...options, copies: Math.max(1, options.copies) }, start, setItems,
      (token, orderNumber) => {
        rememberOrder({ token, orderNumber, slug: shop.slug, at: Date.now() })
        navigate(`/o/${token}`, { replace: true })
      }, setFailure)
    void sending.current.run()
  }

  if (items) {
    return <SendingView items={items} shop={shop} failure={failure} sending={sending.current!}
      startAgain={() => { sending.current?.stop(); setItems(null); setFailure(null) }} />
  }

  return (
    <form className="order-form" onSubmit={send} noValidate>
      <section className="files">
        <h2>{t.files}</h2>
        {files.length > 0 && (
          <ul>{files.map(({ key, file }) => (
            <li key={key}>
              <span className="file-name">{file.name}</span><small>{formatBytes(file.size)}</small>
              <button type="button" className="quiet" aria-label={`${t.remove} ${file.name}`} onClick={() => setFiles(files.filter((f) => f.key !== key))}>{t.remove}</button>
            </li>
          ))}</ul>
        )}
        <label className={`pick ${files.length ? 'again' : ''}`}>
          <input type="file" multiple accept={accept(shop)} onChange={add} />
          {files.length ? t.addMore : t.chooseFiles}
        </label>
        <small>{t.fileHint(limits.maxFiles, limits.maxFileBytes / MB)}</small>
      </section>

      <div className="field copies">
        <span id="copies-label">{t.copies}</span>
        <div role="group" aria-labelledby="copies-label">
          <button type="button" aria-label={t.fewer} disabled={options.copies <= 1} onClick={() => set('copies', options.copies - 1)}>−</button>
          <input aria-labelledby="copies-label" inputMode="numeric" value={options.copies || ''}
            onChange={(e) => set('copies', Math.min(limits.maxCopies, Number(e.target.value.replace(/\D/g, ''))))}
            onBlur={() => set('copies', Math.max(1, options.copies))} />
          <button type="button" aria-label={t.more} disabled={options.copies >= limits.maxCopies} onClick={() => set('copies', options.copies + 1)}>+</button>
        </div>
      </div>
      <Choice label={t.colour} value={options.colour} onChange={(v) => set('colour', v)}
        options={[{ value: 'bw', label: strings.common.colour.bw }, { value: 'colour', label: strings.common.colour.colour }]} />
      <Choice label={t.sides} value={options.sides} onChange={(v) => set('sides', v)}
        options={[{ value: 'single', label: t.single }, { value: 'double', label: t.double }]} />
      <Choice label={t.paper} value={options.paperSize} onChange={(v) => set('paperSize', v)}
        options={shop.paperSizes.map((p) => ({ value: p, label: p }))} />
      <Field label={t.name} hint={t.nameHint} value={options.customerName} onChange={(v) => set('customerName', v)} maxLength={limits.maxName} autoComplete="given-name" required />
      <Field label={t.note} hint={t.noteHint} value={options.note} onChange={(v) => set('note', v)} maxLength={limits.maxNote} multiline />

      {problems.length > 0 && <Notice kind="error">{problems.map((p) => <p key={p}>{p}</p>)}</Notice>}
      <button className="primary big">{t.send}</button>
      <p className="privacy">{t.privacy}</p>
    </form>
  )
}

function SendingView(props: { items: SendItem[]; shop: ShopPage; failure: string | null; sending: Sending; startAgain: () => void }) {
  const { items, shop, sending } = props
  const [problem, setProblem] = useState<string | null>(null)
  const settled = items.every((i) => !['waiting', 'uploading', 'checking'].includes(i.state))
  const bad = items.filter((i) => i.state === 'error' || i.state === 'refused')
  const replace = (key: number, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const found = problemWith(file, shop)
    setProblem(found)
    if (!found) void sending.replace(key, file)
  }
  const attention = settled && bad.length > 0
  return (
    <section className="sending">
      <h2>{attention ? t.problemTitle : t.sendingTitle}</h2>
      {!attention && !props.failure && <p>{t.keepOpen}</p>}
      <ul>{items.map((i) => (
        <li key={i.key} className={i.state}>
          <div className="row">
            <span className="file-name">{i.file.name}</span>
            <span className="state">
              {i.state === 'waiting' && t.waiting}
              {i.state === 'uploading' && `${Math.round(i.progress * 100)}%`}
              {i.state === 'checking' && t.checking}
              {i.state === 'ready' && t.ready}
              {i.state === 'error' && t.uploadFailed}
            </span>
          </div>
          <progress max={1} value={i.progress} aria-label={t.progress(i.file.name)} />
          {i.state === 'error' && <p className="why" role="alert">{errorText(i.reason ?? 'server_error')}</p>}
          {i.state === 'refused' && <p className="why" role="alert">{strings.failReasons[i.reason ?? ''] ?? errorText('server_error')}</p>}
          {settled && !props.failure && i.state === 'error' && <button onClick={() => void sending.retry(i.key)}>{strings.common.retry}</button>}
          {settled && !props.failure && i.state === 'refused' && (
            <label className="pick again"><input type="file" accept={accept(shop)} onChange={(e) => replace(i.key, e)} />{t.replace}</label>
          )}
        </li>
      ))}</ul>
      {problem && <Notice kind="error">{problem}</Notice>}
      {props.failure && <Notice kind="error">{errorText(props.failure)}</Notice>}
      {attention && !props.failure && bad.length < items.length && (
        <button className="primary big" onClick={() => void sending.sendOthers()}>{t.sendWithout}</button>
      )}
      {(attention || props.failure) && <button className="quiet" onClick={props.startAgain}>{t.startAgain}</button>}
    </section>
  )
}
