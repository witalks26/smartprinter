export class ApiError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}
export const codeOf = (err: unknown) => (err instanceof ApiError ? err.code : 'server_error')

let csrf = ''
export const setCsrf = (token: string) => {
  csrf = token
}

export async function api<T = { ok: true }>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { ...(method !== 'GET' && { 'x-csrf-token': csrf }), ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError('network')
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(json.error ?? 'server_error')
  return json
}

export type Status = 'received' | 'approved' | 'printing' | 'done' | 'rejected'
export type FileStatus = 'checking' | 'clean' | 'failed'
export interface ShopPage {
  state: 'open' | 'paused' | 'suspended'
  name: string
  slug: string
  paperSizes: string[]
  extensions: string[]
  limits: { maxFileBytes: number; maxFiles: number; maxOrderBytes: number; maxCopies: number; maxName: number; maxNote: number }
}
interface OrderBase {
  orderNumber: string
  status: Status
  rejectReason: string | null
  customerName: string
  copies: number
  colour: 'bw' | 'colour'
  sides: 'single' | 'double'
  paperSize: string
  fileCount: number
  totalPages: number
  pagesUnknown: boolean
  filesDeleted: boolean
}
export interface CustomerOrder extends OrderBase {
  shopName: string
  slug: string
  submitted: boolean
  files: { id: string; name: string; status: FileStatus; failReason: string | null; uploaded: boolean }[]
  events: { status: Status; at: string }[]
}
export interface ShopOrder extends OrderBase {
  id: string
  note: string | null
  submittedAt: string
}
export interface ShopFile {
  id: string
  name: string
  sizeBytes: number
  pageCount: number | null
  status: FileStatus
  failReason: string | null
  virusScanned: boolean
  mimeType: string
  preview: boolean
}
export interface ShopOrderDetail extends ShopOrder {
  files: ShopFile[]
  events: { status: Status; at: string }[]
}
export interface OrderList {
  orders: ShopOrder[]
  more: boolean
  counts: Record<Status, number>
  today: { orders: number; pages: number }
  newest: { id: string; orderNumber: string; customerName: string; at: string } | null
}
export interface Me {
  csrf: string
  suspended: boolean
  shop: {
    name: string; area: string; city: string; ownerName: string; contact: string; slug: string; url: string
    canChangeSlug: boolean; paused: boolean; retentionHours: number; paperSizes: string[]
  }
  options: { paperSizes: string[]; retentionHours: number[] }
}
export interface AdminShop {
  id: string; name: string; city: string; slug: string; createdAt: string; lastActiveAt: string
  state: 'open' | 'paused' | 'suspended'; weekOrders: number; storageBytes: number
}
export interface AdminShopDetail extends AdminShop {
  area: string; ownerName: string; email: string | null; phone: string | null; url: string; retentionHours: number; allOrders: number
}
