import { Worker } from 'node:worker_threads'
import type { Extension } from './fileTypes.js'

const MAX_BELIEVABLE_PAGES = 10_000

/** Page count, null when it cannot be known, or 'damaged' when the PDF cannot be opened. */
export async function countPages(bytes: Buffer, ext: Extension): Promise<number | null | 'damaged'> {
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'png') return 1
  if (ext !== 'pdf') return null
  return new Promise((resolve) => {
    const worker = new Worker(new URL('../workers/pdf-pages.mjs', import.meta.url), {
      workerData: new Uint8Array(bytes),
      resourceLimits: { maxOldGenerationSizeMb: 384 },
      stdout: true,
      stderr: true,
    })
    const finish = (result: number | null | 'damaged') => {
      clearTimeout(timer)
      resolve(result)
      void worker.terminate()
    }
    const timer = setTimeout(() => finish(null), 20_000)
    worker.on('message', (m: { pages?: number; error?: string }) => {
      if (m.error) finish(m.error === 'damaged' ? 'damaged' : null)
      else finish(m.pages! >= 1 && m.pages! <= MAX_BELIEVABLE_PAGES ? m.pages! : null)
    })
    worker.on('error', () => finish(null))
    worker.on('exit', () => finish(null))
  })
}
