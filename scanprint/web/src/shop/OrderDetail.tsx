import { zip } from 'fflate'
import { useEffect, useRef, useState } from 'react'
import { api, ApiError, type ShopFile, type ShopOrderDetail, type Status } from '../api'
import { useLoad } from '../hooks'
import { errorText, strings } from '../strings'
import { formatBytes, formatTime, Loading, Notice, OrderNumber, useAction } from '../ui'
import { useShop } from './Dashboard'

const t = strings.shop
const REASONS = ['File not clear', 'Wrong file', "Can't print this type", 'Other']
type Next = Exclude<Status, 'received'>
/** Buttons per status, the usual next step first. The server applies the same rules. */
const NEXT: Record<Status, Next[]> = {
  received: ['approved', 'printing', 'rejected'],
  approved: ['printing', 'done', 'rejected'],
  printing: ['done', 'rejected'],
  done: [],
  rejected: [],
}
const LABEL: Record<Next, string> = { approved: t.approve, printing: t.printing, done: t.done, rejected: t.reject }

const signedUrl = async (orderId: string, fileId: string, inline = false) =>
  (await api<{ url: string }>('GET', `/api/shop/orders/${orderId}/files/${fileId}/url${inline ? '?inline=1' : ''}`)).url

async function fetchBytes(url: string) {
  const res = await fetch(url).catch(() => null)
  if (!res?.ok) throw new ApiError('network')
  return res.arrayBuffer()
}

function saveAs(url: string, name = '') {
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
}

/** Zipped in the browser, so the files still travel only through their 5-minute links. */
async function downloadAll(order: ShopOrderDetail, files: ShopFile[]) {
  const entries: Record<string, Uint8Array> = {}
  for (const f of files) {
    let name = f.name
    for (let n = 2; name in entries; n++) name = f.name.replace(/(\.[^.]*)$/, ` (${n})$1`)
    entries[name] = new Uint8Array(await fetchBytes(await signedUrl(order.id, f.id)))
  }
  const data = await new Promise<Uint8Array>((resolve, reject) => zip(entries, { level: 0 }, (err, out) => (err ? reject(err) : resolve(out))))
  const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/zip' }))
  saveAs(url, `${order.orderNumber} ${order.customerName}.zip`)
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function OrderDetail({ id, changes, close }: { id: string; changes: number; close: () => void }) {
  const { data: order, error, reload } = useLoad<ShopOrderDetail>(`/api/shop/orders/${id}`)
  const { refresh } = useShop()
  const [shown, setShown] = useState<string | null>(null)
  const status = useAction()
  const download = useAction()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (changes) void reload()
  }, [changes])

  if (error && !order) return <div className="empty"><Notice kind="error">{errorText(error)}</Notice><button onClick={close}>{strings.common.back}</button></div>
  if (!order) return <Loading />
  const clean = order.files.filter((f) => f.status === 'clean')
  const file = order.files.find((f) => f.id === shown) ?? order.files.find((f) => f.preview && f.status !== 'failed') ?? order.files[0]
  const move = (to: Next, reason?: string) => {
    dialog.current?.close()
    void status.run(async () => {
      try {
        await api('POST', `/api/shop/orders/${id}/status`, { to, reason })
      } finally {
        refresh()
        await reload()
      }
    })
  }

  return (
    <article>
      <button className="quiet back" onClick={close}>{strings.common.back}</button>
      <header>
        <OrderNumber value={order.orderNumber} />
        <div>
          <h1>{order.customerName}</h1>
          <p>{t.tabs[order.status]} · {formatTime(order.events.at(-1)?.at ?? order.submittedAt)}</p>
        </div>
      </header>
      <dl className="specs">
        <div><dt>{strings.upload.copies}</dt><dd>{order.copies}</dd></div>
        <div className={order.colour}><dt>{strings.upload.colour}</dt><dd>{strings.common.colour[order.colour]}</dd></div>
        <div><dt>{strings.upload.sides}</dt><dd>{strings.common.sides[order.sides]}</dd></div>
        <div><dt>{strings.upload.paper}</dt><dd>{order.paperSize}</dd></div>
        <div><dt>{strings.upload.files}</dt><dd>{strings.common.pages(order.totalPages, order.pagesUnknown)}</dd></div>
      </dl>
      {order.note && <p className="note"><b>{t.note}:</b> {order.note}</p>}
      {order.rejectReason && <Notice>{t.rejectedBecause(order.rejectReason)}</Notice>}
      {status.error && <Notice kind="error">{status.error}</Notice>}
      {NEXT[order.status].length > 0 && (
        <div className="actions">
          {NEXT[order.status].map((to, i) => (
            <button key={to} disabled={status.busy} className={i === 0 ? 'primary' : to === 'rejected' ? 'danger' : ''}
              onClick={() => (to === 'rejected' ? dialog.current?.showModal() : move(to))}>{LABEL[to]}</button>
          ))}
        </div>
      )}
      <dialog ref={dialog} aria-labelledby="why">
        <h2 id="why">{t.rejectWhy}</h2>
        {REASONS.map((r) => <button key={r} onClick={() => move('rejected', r)}>{r}</button>)}
        <button className="quiet" onClick={() => dialog.current?.close()}>{t.cancel}</button>
      </dialog>

      {order.filesDeleted ? <Notice><b>{t.filesDeleted}.</b> {t.filesDeletedText}</Notice> : (
        <>
          <ul className="file-list">
            {order.files.map((f) => (
              <li key={f.id}>
                <button className="file" aria-pressed={f.id === file?.id} onClick={() => setShown(f.id)}>
                  <span className="file-name">{f.name}</span>
                  <small>{f.status === 'checking' ? t.checking : f.status === 'failed' ? strings.failReasons[f.failReason ?? ''] : `${strings.common.pages(f.pageCount ?? 0, f.pageCount === null)} · ${formatBytes(f.sizeBytes)}${f.virusScanned ? '' : ` · ${t.notScanned}`}`}</small>
                </button>
                {f.status === 'clean' && (
                  <button disabled={download.busy} aria-label={`${t.download} ${f.name}`} onClick={() => void download.run(async () => saveAs(await signedUrl(id, f.id)))}>{t.download}</button>
                )}
              </li>
            ))}
          </ul>
          {clean.length > 1 && <button disabled={download.busy} onClick={() => void download.run(() => downloadAll(order, clean))}>{download.busy ? t.downloading : t.downloadAll}</button>}
          {download.error && <Notice kind="error">{download.error}</Notice>}
          {file && <Preview key={`${file.id}-${file.status}`} orderId={id} file={file} />}
        </>
      )}
    </article>
  )
}

function Preview({ orderId, file }: { orderId: string; file: ShopFile }) {
  const [image, setImage] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  const isPdf = file.mimeType === 'application/pdf'
  const wanted = file.status === 'clean' && file.preview

  useEffect(() => {
    if (!wanted) return
    let gone = false
    setFailed(false)
    const fail = () => !gone && setFailed(true)
    const url = signedUrl(orderId, file.id, true)
    if (!isPdf) {
      url.then((u) => !gone && setImage(u)).catch(fail)
      return () => void (gone = true)
    }
    // The frame is sandboxed: it gets the bytes, and nothing else of this page.
    const bytes = url.then(fetchBytes)
    bytes.catch(fail)
    const onReady = async (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data !== 'preview-ready') return
      const data = await bytes.catch(() => null)
      if (data && !gone) frame.current?.contentWindow?.postMessage(data.slice(0), '*')
    }
    window.addEventListener('message', onReady)
    return () => {
      gone = true
      window.removeEventListener('message', onReady)
    }
  }, [wanted, attempt])

  if (file.status !== 'clean') return null
  if (!file.preview) return <p className="no-preview">{t.noPreview}</p>
  if (failed) return <Notice kind="error">{t.previewFailed} <button onClick={() => setAttempt(attempt + 1)}>{strings.common.retry}</button></Notice>
  if (isPdf) return <iframe key={attempt} ref={frame} className="preview" sandbox="allow-scripts" src="/preview.html" title={t.previewOf(file.name)} />
  return image ? <img className="preview" src={image} alt={t.previewOf(file.name)} onError={() => setFailed(true)} /> : <Loading />
}
