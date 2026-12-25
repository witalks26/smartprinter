export interface RecentOrder { token: string; orderNumber: string; slug: string; at: number }
const KEY = 'scanprint.orders'
const KEEP_MS = 7 * 24 * 60 * 60 * 1000

// Storage can be switched off (private browsing); the order itself still works.
export function recentOrders(): RecentOrder[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as RecentOrder[]
    return list.filter((o) => Date.now() - o.at < KEEP_MS)
  } catch {
    return []
  }
}
export function rememberOrder(order: RecentOrder) {
  try {
    localStorage.setItem(KEY, JSON.stringify([order, ...recentOrders()].slice(0, 10)))
  } catch { /* see above */ }
}
