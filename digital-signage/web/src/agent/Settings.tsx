import { type FormEvent, useState } from 'react'
import { api, type Me } from '../api'
import { useTitle } from '../hooks'
import { strings } from '../strings'
import { Field, Notice, Select, Switch, useAction } from '../ui'

const t = strings.settings

export function Settings({ me, reload, signOut }: { me: Me; reload: () => Promise<void>; signOut: () => void }) {
  useTitle(t.title)
  const { busy, error, run } = useAction()
  const [businessName, setName] = useState(me.agent.businessName)
  const [sync, setSync] = useState(String(me.agent.syncIntervalSec))
  const [defaultMuted, setMuted] = useState(me.agent.defaultMuted)
  const [saved, setSaved] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setSaved(await run(async () => {
      await api('PATCH', '/api/settings', { businessName, syncIntervalSec: Number(sync), defaultMuted })
      await reload()
    }))
  }
  return (
    <main className="page">
      <h1>{t.title}</h1>
      <form onSubmit={submit} onChange={() => setSaved(false)}>
        <Field label={strings.account.business} value={businessName} onChange={setName} maxLength={80} required />
        <Select label={t.sync} value={sync} onChange={setSync} options={me.options.syncIntervals.map((s) => ({ value: String(s), label: t.intervals[s] ?? `${s} s` }))} />
        <Switch label={t.muted} hint={t.mutedHint} checked={defaultMuted} onChange={setMuted} />
        {error && <Notice kind="error">{error}</Notice>}
        <div className="actions"><button className="primary" disabled={busy}>{strings.common.save}</button>{saved && <span className="saved" role="status">{strings.common.saved}</span>}</div>
      </form>
      <section className="panel">
        <p>{t.signedInAs} <b>{me.agent.contact}</b></p>
        <button onClick={signOut}>{strings.account.signOut}</button>
      </section>
    </main>
  )
}
