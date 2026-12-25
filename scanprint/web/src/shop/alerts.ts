import { useCallback, useEffect, useRef, useState } from 'react'
import type { OrderList } from '../api'
import { strings } from '../strings'

const canNotify = 'Notification' in window
let audio: AudioContext | undefined

/** Two rising notes, made in code so there is no sound file to load. */
function chime() {
  if (audio?.state !== 'running') return
  const start = audio.currentTime
  for (const [i, pitch] of [784, 1175].entries()) {
    const tone = audio.createOscillator()
    const volume = audio.createGain()
    const at = start + i * 0.18
    tone.frequency.value = pitch
    volume.gain.setValueAtTime(0, at)
    volume.gain.linearRampToValueAtTime(0.5, at + 0.02)
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.6)
    tone.connect(volume).connect(audio.destination)
    tone.start(at)
    tone.stop(at + 0.6)
  }
}

async function notify(orderNumber: string, customerName: string) {
  if (!canNotify || Notification.permission !== 'granted') return
  const title = strings.shop.newOrder(orderNumber)
  const options = { body: customerName, icon: '/icon.svg', tag: `order-${orderNumber}` }
  const worker = await navigator.serviceWorker?.getRegistration()
  if (worker?.active) return worker.showNotification(title, options)
  const popup = new Notification(title, options)
  popup.onclick = () => window.focus()
}

/** Sound and pop-up whenever the newest order is newer than the last one seen, however we learned of it. */
export function useOrderAlerts(newest: OrderList['newest'] | undefined) {
  const last = useRef<string | null | undefined>(undefined)
  const [sound, setSound] = useState(audio?.state === 'running')
  const [permission, setPermission] = useState<NotificationPermission>(canNotify ? Notification.permission : 'denied')

  // Browsers allow sound only after a click or key press on the page.
  const enableSound = useCallback(async () => {
    audio ??= new AudioContext()
    if (audio.state !== 'running') await audio.resume().catch(() => {})
    setSound(audio.state === 'running')
  }, [])
  useEffect(() => {
    void navigator.serviceWorker?.register('/sw.js').catch(() => {})
    if (navigator.userActivation?.hasBeenActive) void enableSound()
    const events = ['pointerdown', 'keydown'] as const
    events.forEach((e) => window.addEventListener(e, enableSound))
    return () => events.forEach((e) => window.removeEventListener(e, enableSound))
  }, [enableSound])

  useEffect(() => {
    if (newest === undefined) return
    const before = last.current
    last.current = newest?.at ?? null
    if (before === undefined || !newest || (before && newest.at <= before)) return
    chime()
    notify(newest.orderNumber, newest.customerName).catch(() => {})
  }, [newest])

  const enable = async () => {
    await enableSound()
    if (canNotify) setPermission(await Notification.requestPermission())
    chime() // lets the owner hear what a new order sounds like
  }
  return { sound, permission, enable }
}
