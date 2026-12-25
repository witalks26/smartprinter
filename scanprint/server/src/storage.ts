import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { Config } from './config.js'
import { limits } from './limits.js'

export const orderPrefix = (shopId: string, orderId: string) => `${shopId}/${orderId}/`

/**
 * Two keys per file. The customer's signed URL can only write `incoming`; the server copies the
 * exact bytes it checked to `checked`, the only key the shop can read. So reusing an upload URL
 * after the virus scan cannot swap the file.
 */
export const incomingKey = (shopId: string, orderId: string, fileId: string) =>
  `${orderPrefix(shopId, orderId)}incoming/${fileId}`
export const checkedKey = (shopId: string, orderId: string, fileId: string) =>
  `${orderPrefix(shopId, orderId)}checked/${fileId}`

export class Storage {
  private s3: S3Client
  private bucket: string
  constructor(cfg: Config) {
    this.bucket = cfg.S3_BUCKET
    this.s3 = new S3Client({
      endpoint: cfg.S3_ENDPOINT,
      region: cfg.S3_REGION,
      forcePathStyle: true,
      credentials: { accessKeyId: cfg.S3_ACCESS_KEY_ID, secretAccessKey: cfg.S3_SECRET_ACCESS_KEY },
      // Newer SDK defaults add checksum headers that browsers' plain PUTs do not send.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    })
  }

  check() {
    return this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }))
  }

  /** One key, one content type, one exact size. The size is part of the signature. */
  uploadUrl(key: string, mimeType: string, sizeBytes: number) {
    return getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: mimeType, ContentLength: sizeBytes }),
      {
        expiresIn: limits.uploadUrlSeconds,
        signableHeaders: new Set(['host', 'content-type', 'content-length']),
      },
    )
  }

  downloadUrl(
    key: string,
    file: { name: string; mimeType: string; inline: boolean },
    expiresIn: number = limits.downloadUrlSeconds,
  ) {
    const ascii = file.name.replace(/[^\x20-\x7e]|["\\%]/g, '_')
    const encoded = encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: file.mimeType,
        ResponseContentDisposition: `${file.inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
        ResponseCacheControl: 'private, no-store',
      }),
      { expiresIn },
    )
  }

  /** Null when nothing is there. Refuses to load more than maxBytes. */
  async read(key: string, maxBytes: number): Promise<Buffer | 'too_big' | null> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
      if ((res.ContentLength ?? Infinity) > maxBytes) {
        ;(res.Body as { destroy?: () => void } | undefined)?.destroy?.()
        return 'too_big'
      }
      return Buffer.from(await res.Body!.transformToByteArray())
    } catch (err) {
      if ((err as Error).name === 'NoSuchKey') return null
      throw err
    }
  }

  put(key: string, body: Buffer, mimeType: string) {
    return this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: mimeType }))
  }

  async delete(keys: string[]) {
    if (!keys.length) return
    const res = await this.s3.send(
      new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }),
    )
    if (res.Errors?.length) throw new Error(`storage refused to delete ${res.Errors.length} file(s)`)
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = []
    let token: string | undefined
    do {
      const res = await this.s3.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      )
      for (const o of res.Contents ?? []) keys.push(o.Key!)
      token = res.NextContinuationToken
    } while (token)
    return keys
  }

  /** Deletes whatever is under the prefix, including files the database does not know about. */
  async deletePrefix(prefix: string) {
    const keys = await this.list(prefix)
    for (let i = 0; i < keys.length; i += 1000) await this.delete(keys.slice(i, i + 1000))
  }
}
