import { type FormEvent, useState } from 'react'
import { api } from '../api'
import { strings } from '../strings'
import { Choice, Field, Notice, useAction } from '../ui'
import { useShop } from './Dashboard'

const t = strings.settings

export function Settings() {
  const { me, refresh } = useShop()
  const { shop, options } = me
  const [name, setName] = useState(shop.name)
  const [hours, setHours] = useState(String(shop.retentionHours))
  const [papers, setPapers] = useState(shop.paperSizes)
  const [slug, setSlug] = useState(shop.slug)
  const [saved, setSaved] = useState(false)
  const save = useAction()
  const link = useAction()
  const pause = useAction()
  const patch = async (body: object) => {
    await api('PATCH', '/api/shop/settings', body)
    refresh()
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setSaved(await save.run(() => patch({ name, retentionHours: Number(hours), paperSizes: papers })))
  }

  return (
    <main className="narrow settings">
      <h1>{t.title}</h1>
      <label className="switch">
        <input type="checkbox" role="switch" checked={!shop.paused} disabled={pause.busy} onChange={(e) => void pause.run(() => patch({ paused: !e.target.checked }))} />
        <span><b>{t.taking}</b><small>{t.takingHint}</small></span>
      </label>
      {pause.error && <Notice kind="error">{pause.error}</Notice>}

      <form onSubmit={submit} onChange={() => setSaved(false)}>
        <Field label={t.name} value={name} onChange={setName} maxLength={80} required />
        <Choice label={t.retention} value={hours} onChange={setHours} options={options.retentionHours.map((h) => ({ value: String(h), label: t.retentionHours[h] ?? `${h} h` }))} />
        <small>{t.retentionHint}</small>
        <fieldset className="checks">
          <legend>{t.papers}</legend>
          {options.paperSizes.map((p) => (
            <label key={p}><input type="checkbox" checked={papers.includes(p)} onChange={(e) => setPapers(e.target.checked ? [...papers, p] : papers.filter((x) => x !== p))} />{p}</label>
          ))}
          {!papers.length && <Notice kind="error">{t.papersNeedOne}</Notice>}
        </fieldset>
        {save.error && <Notice kind="error">{save.error}</Notice>}
        <button className="primary" disabled={save.busy || !papers.length}>{t.save}</button>
        {saved && <span className="saved" role="status">{t.saved}</span>}
      </form>

      <form onSubmit={(e) => { e.preventDefault(); void link.run(async () => { await api('POST', '/api/shop/slug', { slug }); refresh() }) }}>
        <h2>{t.link}</h2>
        <p><a href={shop.url}>{shop.url.replace(/^https?:\/\//, '')}</a></p>
        {shop.canChangeSlug ? (
          <>
            <Field label={t.changeLink} hint={`${t.linkRules}. ${t.linkHint}`} value={slug} onChange={(v) => setSlug(v.toLowerCase())} minLength={3} maxLength={40} pattern="[a-z0-9]+(-[a-z0-9]+)*" required />
            {link.error && <Notice kind="error">{link.error}</Notice>}
            <button disabled={link.busy || slug === shop.slug}>{t.changeLink}</button>
          </>
        ) : <small>{t.linkFixed}</small>}
      </form>
    </main>
  )
}
