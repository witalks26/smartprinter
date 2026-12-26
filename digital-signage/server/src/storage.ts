import type { Readable } from 'node:stream'
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { Config } from './config.js'
import { limits } from './limits.js'

export const videoKey = (agentId: string, videoId: string) => `${agentId}/videos/${videoId}.mp4`
export const thumbKey = (agentId: string, videoId: string) => `${agentId}/thumbs/${videoId}.jpg`

export interface Part {
  number: number
  sizeBytes: number
}
/** How a file of this size is cut up. The browser cuts it the same way. */
export function partsOf(sizeBytes: number): Part[] {
  const size = limits.uploadPartBytes
  return Array.from({ length: Math.ceil(sizeBytes / size) }, (_, i) => ({
    number: i + 1, sizeBytes: Math.min(size, sizeBytes - i * size),
  }))
}

const isGone = (err: unknown) => ['NoSuchKey', 'NoSuchUpload', 'NotFound'].includes((err as Error).name)

/**
 * Browsers upload in parts straight to the bucket. Part links stop working for good once the
 * upload is finished, so a file cannot be swapped after it was checked.
 */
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

  async startUpload(key: string): Promise<string> {
    const res = await this.s3.send(new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: key, ContentType: 'video/mp4' }))
    return res.UploadId!
  }

  /** One key, one part, one exact size. The size is part of the signature. */
  partUrl(key: string, uploadId: string, part: Part) {
    return getSignedUrl(
      this.s3,
      new UploadPartCommand({
        Bucket: this.bucket, Key: key, UploadId: uploadId, PartNumber: part.number, ContentLength: part.sizeBytes,
      }),
      { expiresIn: limits.uploadUrlSeconds, signableHeaders: new Set(['host', 'content-length']) },
    )
  }

  /**
   * Joins the parts. 'missing_parts' when some have not arrived; 'gone' when this upload is no
   * longer open, either finished by an earlier try or removed.
   */
  async finishUpload(key: string, uploadId: string, sizeBytes: number): Promise<'done' | 'missing_parts' | 'gone'> {
    try {
      const { Parts = [] } = await this.s3.send(
        new ListPartsCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId, MaxParts: 1000 }))
      const wanted = partsOf(sizeBytes)
      const got = new Map(Parts.map((p) => [p.PartNumber, p]))
      if (wanted.some((p) => got.get(p.number)?.Size !== p.sizeBytes)) return 'missing_parts'
      await this.s3.send(new CompleteMultipartUploadCommand({
        Bucket: this.bucket, Key: key, UploadId: uploadId,
        MultipartUpload: { Parts: wanted.map((p) => ({ PartNumber: p.number, ETag: got.get(p.number)!.ETag })) },
      }))
      return 'done'
    } catch (err) {
      if (isGone(err)) return 'gone'
      throw err
    }
  }

  async abortUpload(key: string, uploadId: string) {
    try {
      await this.s3.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }))
    } catch (err) {
      if (!isGone(err)) throw err
    }
  }

  /** Null when nothing is there. */
  async size(key: string): Promise<number | null> {
    try {
      return (await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }))).ContentLength ?? null
    } catch (err) {
      if (isGone(err)) return null
      throw err
    }
  }

  async stream(key: string): Promise<Readable> {
    const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
    return res.Body as Readable
  }

  downloadUrl(key: string, mimeType: string, expiresIn: number = limits.downloadUrlSeconds) {
    return getSignedUrl(
      this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentType: mimeType }), { expiresIn })
  }

  /** The same link for up to an hour, so a list that refreshes itself does not load every picture again. */
  thumbUrl(key: string) {
    const hour = 3_600_000
    return getSignedUrl(
      this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentType: 'image/jpeg', ResponseCacheControl: 'private, max-age=3600' }),
      { expiresIn: 2 * 3600, signingDate: new Date(Math.floor(Date.now() / hour) * hour) })
  }

  put(key: string, body: Buffer, mimeType: string) {
    return this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: mimeType }))
  }

  /** Deleting a file that is not there is fine. */
  async delete(keys: string[]) {
    if (!keys.length) return
    const res = await this.s3.send(
      new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }),
    )
    if (res.Errors?.length) throw new Error(`storage refused to delete ${res.Errors.length} file(s)`)
  }
}
