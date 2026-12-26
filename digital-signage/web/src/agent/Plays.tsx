import { useState } from 'react'
import type { PlayReport } from '../api'
import { useLoad, useTitle } from '../hooks'
import { errorText, strings } from '../strings'
import { Field, formatLength, formatWhen, Loading, Notice } from '../ui'

const t = strings.plays
const day = (offset = 0) => {
  const d = new Date(Date.now() + offset * 86_400_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function Plays() {
  useTitle(t.title)
  const [from, setFrom] = useState(day(-6))
  const [to, setTo] = useState(day())
  const { data, error } = useLoad<PlayReport>(from && to ? `/api/plays?from=${from}&to=${to}` : null)
  return (
    <main className="page">
      <h1>{t.title}</h1>
      <p className="fine">{t.text}</p>
      <div className="pair">
        <Field label={t.from} type="date" value={from} onChange={setFrom} required />
        <Field label={t.to} type="date" value={to} onChange={setTo} required />
      </div>
      {error ? <Notice kind="error">{errorText(error)}</Notice> : !data ? <Loading /> : !data.rows.length ? <p className="empty">{t.empty}</p> : (
        <>
          <p><b>{t.total(data.total)}</b></p>
          {data.more && <Notice kind="warn">{t.more}</Notice>}
          <table className="stack">
            <thead><tr>{[t.video, t.advertiser, t.screen, t.count, t.time, t.last].map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{data.rows.map((r) => (
              <tr key={r.videoId + r.screenId}>
                <td><b>{r.title}</b></td>
                <td data-label={t.advertiser}>{r.advertiserName || strings.videos.noAdvertiser}</td>
                <td data-label={t.screen}>{r.screenName}, {r.areaName}</td>
                <td data-label={t.count} className="num">{r.plays.toLocaleString('en-IN')}</td>
                <td data-label={t.time} className="num">{formatLength(r.seconds)}</td>
                <td data-label={t.last}>{formatWhen(r.lastAt)}</td>
              </tr>
            ))}</tbody>
          </table>
        </>
      )}
    </main>
  )
}
