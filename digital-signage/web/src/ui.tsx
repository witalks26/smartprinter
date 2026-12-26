import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import { codeOf } from './api'
import { errorText, strings } from './strings'

export const Notice = ({ kind = 'info', children }: { kind?: 'info' | 'error' | 'warn'; children: ReactNode }) => (
  <div className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>
)

export const Loading = () => <p className="loading" role="status">{strings.common.loading}</p>

export const Failed = ({ code, retry }: { code: string; retry: () => void }) =>
  code === 'not_found' || code === 'bad_input' ? <NotFound /> : (
    <main className="narrow">
      <Notice kind="error">{errorText(code)}</Notice>
      <button onClick={retry}>{strings.common.retry}</button>
    </main>
  )

export const NotFound = () => (
  <main className="narrow">
    <h1>{strings.common.notFoundTitle}</h1>
    <p>{strings.common.notFoundText}</p>
    <Link className="button" to="/">{strings.common.home}</Link>
  </main>
)

export function Field(props: {
  label: string; hint?: string; value: string; onChange: (v: string) => void
  type?: string; autoComplete?: string; maxLength?: number; required?: boolean; minLength?: number; min?: string; max?: string
}) {
  const id = useId()
  const { label, hint, onChange, ...rest } = props
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input {...rest} id={id} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(e) => onChange(e.target.value)} />
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  )
}

export function Select<T extends string>(props: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <select id={id} value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  )
}

export function Choice<T extends string>(props: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  const name = useId()
  return (
    <fieldset className="choice">
      <legend>{props.label}</legend>
      <div>
        {props.options.map((o) => (
          <label key={o.value}>
            <input type="radio" name={name} checked={o.value === props.value} onChange={() => props.onChange(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export const Switch = (props: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) => (
  <label className="switch">
    <input type="checkbox" role="switch" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
    <span><b>{props.label}</b>{props.hint && <small>{props.hint}</small>}</span>
  </label>
)

/** Runs one action at a time and keeps its error for display. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      return true
    } catch (err) {
      setError(errorText(codeOf(err)))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

/** A dialog that is open for as long as it is on the page. */
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); close() }}>
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  )
}

export function Confirm(props: { title: string; yes: string; danger?: boolean; action: () => Promise<unknown>; done?: () => void; close: () => void; children?: ReactNode }) {
  const { busy, error, run } = useAction()
  const go = async () => {
    if (!(await run(props.action))) return
    props.close()
    props.done?.()
  }
  return (
    <Modal title={props.title} close={props.close}>
      {props.children}
      {error && <Notice kind="error">{error}</Notice>}
      <div className="actions">
        <button className={props.danger ? 'danger' : 'primary'} disabled={busy} onClick={() => void go()}>{props.yes}</button>
        <button className="quiet" onClick={props.close}>{strings.common.cancel}</button>
      </div>
    </Modal>
  )
}

export const Status = ({ value }: { value: 'online' | 'offline' | 'unpaired' }) => (
  <span className={`status ${value}`}>{strings.status[value]}</span>
)

const asDate = (value: string) => new Date(value.length === 10 ? `${value}T00:00` : value)
export const formatDate = (value: string) => asDate(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
export const formatWhen = (value: string) =>
  asDate(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
export function formatBytes(n: number) {
  if (n < 1024 * 1024) return `${Math.ceil(n / 1024)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(n < 1024 ** 4 ? 1 : 0).replace(/\.0$/, '')} GB`
}
export function formatLength(seconds: number) {
  const s = Math.round(seconds)
  const mmss = `${Math.floor(s / 60) % 60}:${String(s % 60).padStart(2, '0')}`
  return s < 3600 ? mmss : `${Math.floor(s / 3600)}:${mmss.padStart(5, '0')}`
}
