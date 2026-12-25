import { createContext, useCallback, useContext, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useNavigate } from 'react-router'
import { api, type Me, type OrderList, setCsrf } from '../api'
import { useLive, useLoad, useTitle } from '../hooks'
import { strings } from '../strings'
import { Failed, Loading, NotFound, Notice } from '../ui'
import { useOrderAlerts } from './alerts'
import { Orders } from './Orders'
import { Poster } from './Poster'
import { Settings } from './Settings'

const t = strings.shop
const ShopContext = createContext<{ me: Me; changes: number; refresh: () => void }>(null!)
/** `changes` goes up each time the server reports news; screens reload their own data when it does. */
export const useShop = () => useContext(ShopContext)

export default function Dashboard() {
  const me = useLoad<Me>('/api/shop/me')
  if (me.data) setCsrf(me.data.csrf)
  if (me.error === 'signed_out') return <Navigate to="/signin" replace />
  if (!me.data) return me.error ? <Failed code={me.error} retry={me.reload} /> : <Loading />
  return <SignedIn me={me.data} reloadMe={me.reload} />
}

function SignedIn({ me, reloadMe }: { me: Me; reloadMe: () => void }) {
  const navigate = useNavigate()
  const [changes, setChanges] = useState(0)
  const news = useLoad<OrderList>(me.suspended ? null : '/api/shop/orders?status=received')
  const refresh = useCallback(() => {
    reloadMe()
    void news.reload()
    setChanges((n) => n + 1)
  }, [reloadMe, news.reload])
  const connected = useLive('/api/shop/events', refresh)
  const alerts = useOrderAlerts(news.data?.newest)
  const waiting = news.data?.counts.received ?? 0
  useTitle(me.suspended ? t.suspendedTitle : t.tabTitle(waiting))

  const signOut = async () => {
    await api('POST', '/api/shop/logout').catch(() => {})
    navigate('/signin')
  }
  const resume = async () => {
    await api('PATCH', '/api/shop/settings', { paused: false }).catch(() => {})
    refresh()
  }

  return (
    <ShopContext value={{ me, changes, refresh }}>
      <div className="shell">
        <header className="bar">
          <strong>{me.shop.name}</strong>
          {!me.suspended && (
            <nav>
              <NavLink to="/dashboard" end>{t.orders}{waiting > 0 && <b className="count">{waiting}</b>}</NavLink>
              <NavLink to="/dashboard/poster">{t.poster}</NavLink>
              <NavLink to="/dashboard/settings">{t.settings}</NavLink>
            </nav>
          )}
          <button className="quiet" onClick={signOut}>{t.signOut}</button>
        </header>
        {me.suspended ? (
          <main className="narrow"><h1>{t.suspendedTitle}</h1><p>{t.suspendedText}</p></main>
        ) : (
          <>
            {me.shop.paused && <Notice kind="warn">{t.paused} <button onClick={resume}>{t.resume}</button></Notice>}
            {alerts.permission === 'default' ? (
              <Notice>{t.alertsOff} <button onClick={alerts.enable}>{t.alertsOn}</button></Notice>
            ) : !alerts.sound ? (
              <Notice>{t.soundOff} <button onClick={alerts.enable}>{t.soundOn}</button></Notice>
            ) : alerts.permission === 'denied' && <p className="fine">{t.alertsBlocked}</p>}
            {!connected && <Notice kind="warn">{t.offline}</Notice>}
            <Routes>
              <Route index element={<Orders />} />
              <Route path="orders/:id" element={<Orders />} />
              <Route path="poster" element={<Poster />} />
              <Route path="settings" element={<Settings />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </>
        )}
      </div>
    </ShopContext>
  )
}
