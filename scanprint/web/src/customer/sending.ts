import { api, ApiError, type CustomerOrder, codeOf } from '../api'

export type SendState = 'waiting' | 'uploading' | 'checking' | 'ready' | 'error' | 'refused'
export interface SendItem {
  key: number
  file: File
  state: SendState
  progress: number
  /** Error code for "error", fail reason for "refused". */
  reason?: string
  fileId?: string
}

export interface OrderOptions {
  customerName: string; note: string; copies: number; colour: 'bw' | 'colour'; sides: 'single' | 'double'; paperSize: string
}

const PARALLEL = 2
const TRIES = 4
/** After this the shop gets the order anyway, with the slow file still marked "Checking". */
const CHECK_WAIT_MS = 25_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Creates the order, uploads its files straight to storage, waits for the checks, then sends it. */
export class Sending {
  private token = ''
  private running = false
  private stopped = false
  constructor(
    private slug: string,
    private options: OrderOptions,
    private items: SendItem[],
    private show: (items: SendItem[]) => void,
    private sent: (token: string, orderNumber: string) => void,
    private failed: (code: string) => void,
  ) {}

  private update(item: SendItem, change: Partial<SendItem>) {
    Object.assign(item, change)
    if (!this.stopped) this.show(this.items.map((i) => ({ ...i })))
  }

  /** Does whatever is left to do. Called again after a retry, a replacement or a removal. */
  async run() {
    if (this.running || this.stopped) return
    this.running = true
    try {
      if (!this.token) {
        const order = await api<{ token: string; fileIds: string[] }>('POST', `/api/public/shops/${this.slug}/orders`, {
          ...this.options, files: this.items.map((i) => ({ name: i.file.name, size: i.file.size })),
        })
        this.token = order.token
        this.items.forEach((item, i) => (item.fileId = order.fileIds[i]))
      }
      const queue = this.items.filter((i) => i.state === 'waiting')
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        for (let item = queue.shift(); item && !this.stopped; item = queue.shift()) await this.upload(item)
      }))
      await this.waitForChecks()
      if (this.stopped) return
      const bad = this.items.filter((i) => i.state === 'error' || i.state === 'refused')
      if (bad.length) return
      const { orderNumber } = await this.keepTrying(() => api<{ orderNumber: string }>('POST', `/api/public/orders/${this.token}/submit`))
      if (!this.stopped) this.sent(this.token, orderNumber)
    } catch (err) {
      if (!this.stopped) this.failed(codeOf(err))
    } finally {
      this.running = false
    }
  }

  private async keepTrying<T>(fn: () => Promise<T>): Promise<T> {
    for (let n = 1; ; n++) {
      try {
        return await fn()
      } catch (err) {
        if (n >= TRIES || this.stopped || !['network', 'server_error'].includes(codeOf(err))) throw err
        await sleep(1000 * 2 ** n)
      }
    }
  }

  private async upload(item: SendItem) {
    const path = `/api/public/orders/${this.token}/files/${item.fileId}`
    try {
      this.update(item, { state: 'uploading', progress: 0, reason: undefined })
      await this.keepTrying(async () => {
        const { url, contentType } = await api<{ url: string; contentType: string }>('POST', `${path}/url`)
        await this.put(item, url, contentType)
      })
      await this.keepTrying(() => api('POST', `${path}/uploaded`))
      this.update(item, { state: 'checking', progress: 1 })
    } catch (err) {
      this.update(item, { state: 'error', reason: codeOf(err) })
    }
  }

  /** XMLHttpRequest, because fetch cannot report upload progress. */
  private put(item: SendItem, url: string, contentType: string) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', url)
      xhr.setRequestHeader('content-type', contentType)
      xhr.upload.onprogress = (e) => e.lengthComputable && this.update(item, { progress: e.loaded / e.total })
      xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new ApiError('server_error')))
      xhr.onerror = () => reject(new ApiError('network'))
      xhr.send(item.file)
    })
  }

  private async waitForChecks() {
    const until = Date.now() + CHECK_WAIT_MS
    while (!this.stopped && this.items.some((i) => i.state === 'checking')) {
      const order = await api<CustomerOrder>('GET', `/api/public/orders/${this.token}`).catch(() => null)
      for (const f of order?.files ?? []) {
        const item = this.items.find((i) => i.fileId === f.id)
        if (item?.state !== 'checking' || f.status === 'checking') continue
        this.update(item, f.status === 'clean' ? { state: 'ready' } : { state: 'refused', reason: f.failReason ?? undefined })
      }
      if (Date.now() > until) return
      if (this.items.some((i) => i.state === 'checking')) await sleep(700)
    }
  }

  private find = (key: number) => this.items.find((i) => i.key === key)!
  private forget = (item: SendItem) => api('DELETE', `/api/public/orders/${this.token}/files/${item.fileId}`)

  retry(key: number) {
    this.update(this.find(key), { state: 'waiting' })
    return this.run()
  }

  async replace(key: number, file: File) {
    const item = this.find(key)
    this.update(item, { file, state: 'uploading', progress: 0, reason: undefined })
    try {
      await this.forget(item)
      const { fileId } = await api<{ fileId: string }>('POST', `/api/public/orders/${this.token}/files`, { name: file.name, size: file.size })
      this.update(item, { fileId, state: 'waiting' })
    } catch (err) {
      return this.failed(codeOf(err))
    }
    await this.run()
  }

  /** Leaves out the files that had a problem. */
  async sendOthers() {
    const bad = this.items.filter((i) => i.state === 'error' || i.state === 'refused')
    try {
      for (const item of bad) await this.forget(item)
    } catch (err) {
      return this.failed(codeOf(err))
    }
    this.items = this.items.filter((i) => !bad.includes(i))
    this.show([...this.items])
    await this.run()
  }

  stop() {
    this.stopped = true
  }
}
