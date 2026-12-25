// Runs in its own thread with a memory cap and a time limit: the PDF comes from a stranger.
import { parentPort, workerData } from 'node:worker_threads'
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs'

try {
  const doc = await getDocument({
    data: workerData,
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: VerbosityLevel.ERRORS,
  }).promise
  parentPort.postMessage({ pages: doc.numPages })
} catch (err) {
  parentPort.postMessage({ error: err?.name === 'PasswordException' ? 'password' : 'damaged' })
}
