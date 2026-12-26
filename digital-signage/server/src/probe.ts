import { spawn } from 'node:child_process'
import type { Config } from './config.js'
import { limits } from './limits.js'

export type RejectReason =
  | 'not_video' | 'codec' | 'pixel_format' | 'resolution' | 'fps' | 'audio' | 'too_short' | 'too_long' | 'damaged'

export interface VideoFacts {
  codec: string | null
  width: number | null
  height: number | null
  durationSec: number | null
}

/** ffprobe or ffmpeg ran but could not do its work on this file. */
export class ToolFailed extends Error {}

interface Stream {
  codec_type?: string; codec_name?: string; pix_fmt?: string; width?: number; height?: number
  avg_frame_rate?: string; duration?: string; disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number }[]
}
export interface Probe {
  streams?: Stream[]
  format?: { duration?: string }
}

const ratio = (text = '0/0') => {
  const [a = 0, b = 1] = text.split('/').map(Number)
  return b ? a / b : 0
}

/** Decides from what is really inside the file, never from its name. */
export function judge(probe: Probe): { facts: VideoFacts; reason: RejectReason | null } {
  const rules = limits.video
  const streams = probe.streams ?? []
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  if (!video?.width || !video.height) {
    return { facts: { codec: null, width: null, height: null, durationSec: null }, reason: 'not_video' }
  }
  const durationSec = Number(video.duration ?? probe.format?.duration) || 0
  // Phones store upright clips sideways, with a note to turn them.
  const turned = video.side_data_list?.some((d) => Math.abs(d.rotation ?? 0) % 180 === 90)
  const [width, height] = turned ? [video.height, video.width] : [video.width, video.height]
  const facts = { codec: video.codec_name ?? null, width, height, durationSec }
  const audio = streams.filter((s) => s.codec_type === 'audio')

  let reason: RejectReason | null = null
  // Size first: "this is 4K" helps more than "this is HEVC" when both are true.
  if (Math.max(width, height) > rules.maxLongSide || Math.min(width, height) > rules.maxShortSide) reason = 'resolution'
  else if (video.codec_name !== rules.codec) reason = 'codec'
  else if (!(rules.pixelFormats as readonly string[]).includes(video.pix_fmt ?? '')) reason = 'pixel_format'
  else if (ratio(video.avg_frame_rate) > rules.maxFps) reason = 'fps'
  // Newer iPhones add a second, spatial audio track. Players use the AAC one.
  else if (audio.length && !audio.some((s) => s.codec_name === rules.audioCodec)) reason = 'audio'
  else if (durationSec < rules.minSeconds) reason = 'too_short'
  else if (durationSec > rules.maxSeconds) reason = 'too_long'
  return { facts, reason }
}

export class VideoTools {
  /** The file is untrusted: only the MP4/MOV reader is allowed, and it may open nothing but the given link. */
  private input: string[]
  constructor(private cfg: Pick<Config, 'FFPROBE_PATH' | 'FFMPEG_PATH' | 'S3_ENDPOINT'>) {
    const protocols = cfg.S3_ENDPOINT.startsWith('https:') ? 'https,tls,tcp' : 'http,tcp'
    this.input = ['-protocol_whitelist', protocols, '-f', 'mov']
  }

  /** Reads only the parts of the file it needs, through a signed link. Null when it is no MP4 or MOV. */
  async probe(url: string): Promise<Probe | null> {
    const { code, out, err } = await run(this.cfg.FFPROBE_PATH, [
      '-v', 'error', ...this.input, '-show_streams', '-show_format', '-of', 'json', '-i', url,
    ])
    if (code === 0) return JSON.parse(out.toString())
    if (/Invalid data found|moov atom not found/.test(err)) return null
    throw new ToolFailed('ffprobe failed')
  }

  async thumbnail(url: string): Promise<Buffer> {
    const { code, out } = await run(this.cfg.FFMPEG_PATH, [
      '-v', 'error', '-nostdin', '-threads', '1', '-ss', '1', ...this.input, '-i', url,
      '-map', '0:V:0', '-frames:v', '1', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease:force_divisible_by=2',
      '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-q:v', '5', '-f', 'image2pipe', 'pipe:1',
    ])
    if (code !== 0 || !out.length) throw new ToolFailed('ffmpeg could not read a frame')
    return out
  }

  async check() {
    for (const tool of [this.cfg.FFPROBE_PATH, this.cfg.FFMPEG_PATH]) await run(tool, ['-version'])
  }
}

const MAX_OUTPUT = 4 * 1024 * 1024
function run(command: string, args: string[]): Promise<{ code: number | null; out: Buffer; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000, killSignal: 'SIGKILL' })
    const out: Buffer[] = []
    let size = 0
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => {
      out.push(chunk)
      if ((size += chunk.length) > MAX_OUTPUT) child.kill('SIGKILL')
    })
    child.stderr.on('data', (chunk: Buffer) => { if (err.length < 10_000) err += chunk })
    child.on('error', reject) // the program is not installed
    child.on('close', (code) => resolve({ code, out: Buffer.concat(out), err }))
  })
}
