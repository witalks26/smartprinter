import net from 'node:net'
import type { Config } from './config.js'

/** Throws when no verdict is possible. The file then stays "Checking" and is tried again. */
export type Scan = (bytes: Buffer) => Promise<'clean' | 'infected' | 'not_scanned'>

export function createScanner(cfg: Config): Scan {
  // The owner's choice. File types are still checked, and the dashboard marks these files.
  if (cfg.SCANNER === 'off') return async () => 'not_scanned'
  if (cfg.SCANNER === 'stub') {
    return async (bytes) => (bytes.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') ? 'infected' : 'clean')
  }
  return (bytes) => clamav(bytes, cfg.CLAMAV_HOST, cfg.CLAMAV_PORT)
}

/** ClamAV's INSTREAM command: length-prefixed chunks, ended by a zero length. */
function clamav(bytes: Buffer, host: string, port: number) {
  return new Promise<'clean' | 'infected'>((resolve, reject) => {
    const socket = net.connect({ host, port })
    let answer = ''
    socket.setTimeout(60_000, () => socket.destroy(new Error('virus scanner timed out')))
    socket.on('error', reject)
    socket.on('data', (d) => (answer += d.toString('utf8')))
    socket.on('close', () => {
      const text = answer.replace(/\0/g, '').trim()
      if (text === 'stream: OK') resolve('clean')
      else if (text.endsWith(' FOUND')) resolve('infected')
      else reject(new Error(`virus scanner gave no verdict: ${text.slice(0, 100)}`))
    })
    socket.on('connect', () => {
      socket.write('zINSTREAM\0')
      const size = Buffer.alloc(4)
      size.writeUInt32BE(bytes.length)
      if (bytes.length) {
        socket.write(size)
        socket.write(bytes)
      }
      socket.write(Buffer.alloc(4))
    })
  })
}
