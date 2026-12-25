import type { FastifyReply, FastifyRequest } from 'fastify'
import pg from 'pg'
import type { Sql } from './db.js'
import { ApiError } from './errors.js'

export interface LiveEvent {
  shopId: string
  orderId?: string
  /** order: the shop and the customer care. draft: still uploading, customer only. shop: settings or suspension. */
  kind: 'order' | 'draft' | 'shop'
}

/** Sent when the transaction commits. Carries ids only; browsers then fetch what they may see. */
export const publish = (sql: Sql, event: LiveEvent) =>
  sql.query("SELECT pg_notify('scanprint', $1)", [JSON.stringify(event)])

/** Postgres LISTEN/NOTIFY to server-sent events, so several server instances stay in step. */
export class Live {
  private streams = new Map<string, Set<FastifyReply>>()
  private client?: pg.Client
  private retry?: NodeJS.Timeout
  private heartbeat?: NodeJS.Timeout
  private closed = false
  constructor(private url: string) {}

  async start() {
    this.heartbeat = setInterval(() => this.sendAll(': keep-alive\n\n'), 25_000)
    await this.connect()
  }

  private async connect() {
    const client = new pg.Client({ connectionString: this.url, keepAlive: true })
    let lost = false
    const onLost = () => {
      if (lost || this.closed) return
      lost = true
      client.end().catch(() => {})
      this.retry = setTimeout(() => this.connect().catch(onLost), 2000)
    }
    client.on('error', onLost)
    client.on('end', onLost)
    client.on('notification', (msg) => this.onEvent(JSON.parse(msg.payload!) as LiveEvent))
    try {
      await client.connect()
      await client.query('LISTEN scanprint')
    } catch {
      return onLost()
    }
    this.client = client
    // Anything may have been missed while disconnected, so everyone refreshes once.
    this.sendAll('data: refresh\n\n')
  }

  private onEvent(e: LiveEvent) {
    if (e.kind !== 'draft') this.send(`shop:${e.shopId}`)
    if (e.orderId) this.send(`order:${e.orderId}`)
  }

  private send(topic: string) {
    for (const reply of this.streams.get(topic) ?? []) reply.raw.write('data: refresh\n\n')
  }

  private sendAll(text: string) {
    for (const set of this.streams.values()) for (const reply of set) reply.raw.write(text)
  }

  open(topic: string, maxStreams: number, req: FastifyRequest, reply: FastifyReply) {
    const set = this.streams.get(topic) ?? new Set()
    if (set.size >= maxStreams) throw new ApiError(429, 'too_many')
    this.streams.set(topic, set.add(reply))
    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    })
    reply.raw.write('retry: 3000\ndata: refresh\n\n')
    reply.raw.on('error', () => {})
    reply.raw.on('close', () => {
      set.delete(reply)
      if (!set.size) this.streams.delete(topic)
    })
  }

  async stop() {
    this.closed = true
    clearInterval(this.heartbeat)
    clearTimeout(this.retry)
    for (const set of this.streams.values()) for (const reply of set) reply.raw.end()
    await this.client?.end().catch(() => {})
  }
}
