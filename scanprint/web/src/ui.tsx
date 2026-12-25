import { type ReactNode, useId, useState } from 'react'
import { codeOf } from './api'
import { errorText, strings } from './strings'

export const Notice = ({ kind = 'info', children }: { kind?: 'info' | 'error' | 'warn'; children: ReactNode }) => (
  <div className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>
)

export const Loading = () => <p className="loading" role="status">{strings.common.loading}</p>

export const Failed = ({ code, retry }: { code: string; retry: () => void }) =>
  code === 'not_found' ? <NotFound /> : (
    <main className="narrow">
      <Notice kind="error">{errorText(code)}</Notice>
      <button onClick={retry}>{strings.common.retry}</button>
    </main>
  )

export const NotFound = () => (
  <main className="narrow">
    <h1>{strings.common.notFoundTitle}</h1>
    <p>{strings.common.notFoundText}</p>
  </main>
)

export function Field(props: {
  label: string; hint?: string; value: string; onChange: (v: string) => void
  type?: string; autoComplete?: string; maxLength?: number; required?: boolean; minLength?: number; pattern?: string; multiline?: boolean
}) {
  const id = useId()
  const { label, hint, onChange, multiline, ...rest } = props
  const shared = {
    ...rest, id, 'aria-describedby': hint ? `${id}-hint` : undefined,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  }
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {multiline ? <textarea {...{ ...shared, type: undefined, pattern: undefined }} rows={2} /> : <input {...shared} />}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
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

export const OrderNumber = ({ value }: { value: string }) => <strong className="ticket">{value}</strong>

export const formatDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
export const formatTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
export function formatBytes(n: number) {
  if (n < 1024 * 1024) return `${Math.ceil(n / 1024)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}
