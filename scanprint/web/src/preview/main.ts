/**
 * Runs inside <iframe sandbox="allow-scripts">: no cookies, no access to the dashboard.
 * The dashboard hands over the PDF's bytes; nothing is sent back.
 */
import { getDocument, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
// Loaded in this frame, because a sandboxed frame may not start a separate worker file.
import * as worker from 'pdfjs-dist/legacy/build/pdf.worker.mjs'

;(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker

const message = document.getElementById('message')!
const pages = document.getElementById('pages')!
const say = (text: string) => {
  message.textContent = text
  message.hidden = !text
}
// Not location.origin: a sandboxed frame reports "null" there.
const base = new URL('/pdfjs/', location.href).href

window.addEventListener('message', async (event) => {
  if (event.source !== window.parent || !(event.data instanceof ArrayBuffer)) return
  try {
    const doc = await getDocument({
      data: new Uint8Array(event.data),
      enableXfa: false,
      wasmUrl: `${base}wasm/`,
      cMapUrl: `${base}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${base}standard_fonts/`,
      iccUrl: `${base}iccs/`,
    }).promise
    say('')
    await showPages(doc)
  } catch (err) {
    say(
      (err as Error).name === 'PasswordException'
        ? 'This PDF is locked with a password. Download it, and ask the customer for the password.'
        : 'This PDF cannot be shown here. Download it to open it.',
    )
  }
})

/** Draws pages as they scroll near, and drops far ones, so a long PDF does not fill the memory. */
async function showPages(doc: PDFDocumentProxy) {
  const first = (await doc.getPage(1)).getViewport({ scale: 1 })
  const seen = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const canvas = e.target as HTMLCanvasElement
        if (e.isIntersecting) void drawPage(doc, canvas)
        else if (canvas.dataset.drawn) {
          canvas.width = 0
          delete canvas.dataset.drawn
        }
      }
    },
    { rootMargin: '1200px' },
  )
  for (let n = 1; n <= doc.numPages; n++) {
    const canvas = document.createElement('canvas')
    canvas.dataset.page = String(n)
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`)
    size(canvas, first.width, first.height)
    pages.append(canvas)
    seen.observe(canvas)
  }
}

function size(canvas: HTMLCanvasElement, width: number, height: number) {
  const shown = Math.min(document.body.clientWidth - 24, 900)
  canvas.style.width = `${shown}px`
  canvas.style.height = `${(shown * height) / width}px`
}

async function drawPage(doc: PDFDocumentProxy, canvas: HTMLCanvasElement) {
  if (canvas.dataset.drawn) return
  canvas.dataset.drawn = '1'
  const page = await doc.getPage(Number(canvas.dataset.page))
  const natural = page.getViewport({ scale: 1 })
  size(canvas, natural.width, natural.height)
  const scale = (parseFloat(canvas.style.width) / natural.width) * Math.min(devicePixelRatio, 2)
  const viewport = page.getViewport({ scale })
  canvas.width = viewport.width
  canvas.height = viewport.height
  await page.render({ canvas, viewport }).promise.catch(() => {})
}

window.parent.postMessage('preview-ready', '*')
