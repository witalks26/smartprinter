// Only shows new-order notifications (Android browsers need a service worker for that). It caches nothing.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((tabs) => {
      const tab = tabs.find((t) => new URL(t.url).pathname.startsWith('/dashboard'))
      return tab ? tab.focus() : self.clients.openWindow('/dashboard')
    }),
  )
})
