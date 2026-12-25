import { type FormEvent, type ReactNode, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api } from '../api'
import { useTitle } from '../hooks'
import { strings } from '../strings'
import { Field, Notice, useAction } from '../ui'

const t = strings.account

function Page(props: { title: string; text?: string; submit: string; busy: boolean; error: string | null; onSubmit: () => void; children: ReactNode; links?: ReactNode }) {
  useTitle(props.title)
  return (
    <main className="narrow">
      <h1>{props.title}</h1>
      {props.text && <p>{props.text}</p>}
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); props.onSubmit() }}>
        {props.children}
        {props.error && <Notice kind="error">{props.error}</Notice>}
        <button className="primary big" disabled={props.busy}>{props.submit}</button>
      </form>
      {props.links && <p className="links">{props.links}</p>}
    </main>
  )
}

export function SignUp() {
  const navigate = useNavigate()
  const { busy, error, run } = useAction()
  const [v, setV] = useState({ shopName: '', area: '', city: '', ownerName: '', contact: '', password: '' })
  const field = (key: keyof typeof v) => ({ value: v[key], onChange: (value: string) => setV({ ...v, [key]: value }), required: true })
  return (
    <Page title={t.signUpTitle} text={t.signUpText} submit={t.signUp} busy={busy} error={error}
      onSubmit={async () => { if (await run(() => api('POST', '/api/shop/signup', v))) navigate('/dashboard/poster') }}
      links={<>{t.haveShop} <Link to="/signin">{t.signIn}</Link></>}>
      <Field label={t.shopName} {...field('shopName')} maxLength={80} autoComplete="organization" />
      <div className="pair">
        <Field label={t.area} {...field('area')} maxLength={80} />
        <Field label={t.city} {...field('city')} maxLength={80} autoComplete="address-level2" />
      </div>
      <Field label={t.ownerName} {...field('ownerName')} maxLength={80} autoComplete="name" />
      <Field label={t.contact} hint={t.contactHint} {...field('contact')} autoComplete="username" />
      <Field label={t.password} hint={t.passwordHint} {...field('password')} type="password" minLength={8} autoComplete="new-password" />
    </Page>
  )
}

export function SignIn() {
  const navigate = useNavigate()
  const { busy, error, run } = useAction()
  const [contact, setContact] = useState('')
  const [password, setPassword] = useState('')
  return (
    <Page title={t.signInTitle} submit={t.signIn} busy={busy} error={error}
      onSubmit={async () => { if (await run(() => api('POST', '/api/shop/login', { contact, password }))) navigate('/dashboard') }}
      links={<><Link to="/forgot">{t.forgot}</Link><br />{t.noShop} <Link to="/signup">{t.signUpTitle}</Link></>}>
      <Field label={t.contact} value={contact} onChange={setContact} autoComplete="username" required />
      <Field label={t.password} value={password} onChange={setPassword} type="password" autoComplete="current-password" required />
    </Page>
  )
}

export function Forgot() {
  const { busy, error, run } = useAction()
  const [contact, setContact] = useState('')
  const [result, setResult] = useState<{ emailEnabled: boolean } | null>(null)
  return (
    <Page title={t.forgotTitle} text={t.forgotText} submit={t.sendLink} busy={busy} error={error}
      onSubmit={() => void run(async () => setResult(await api('POST', '/api/shop/forgot', { contact })))}
      links={<Link to="/signin">{t.signIn}</Link>}>
      <Field label={strings.admin.email} hint={t.forgotPhone} value={contact} onChange={setContact} type="email" autoComplete="username" required />
      {result && <Notice>{result.emailEnabled ? t.forgotSent : t.forgotNoMail}</Notice>}
    </Page>
  )
}

export function Reset() {
  const { busy, error, run } = useAction()
  const [password, setPassword] = useState('')
  const [done, setDone] = useState(false)
  if (done) {
    return <main className="narrow"><Notice>{t.resetDone}</Notice><Link className="button" to="/signin">{t.signIn}</Link></main>
  }
  return (
    <Page title={t.resetTitle} submit={t.savePassword} busy={busy} error={error}
      onSubmit={async () => setDone(await run(() => api('POST', '/api/shop/reset', { token: location.hash.slice(1), password })))}>
      <Field label={t.newPassword} hint={t.passwordHint} value={password} onChange={setPassword} type="password" minLength={8} autoComplete="new-password" required />
    </Page>
  )
}
