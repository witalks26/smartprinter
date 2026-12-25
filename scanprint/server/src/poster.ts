import { createRequire } from 'node:module'
import * as fontkit from 'fontkit'
import type { Font } from 'fontkit'
import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'

/**
 * Text is drawn as outlines, not embedded fonts: that gives correct Telugu, Hindi, Tamil and
 * Kannada shaping in shop names, and prints the same everywhere.
 */
const require = createRequire(import.meta.url)
const FONTS = [
  ['noto-sans', 'latin'], ['noto-sans', 'latin-ext'], ['noto-sans-telugu', 'telugu'],
  ['noto-sans-devanagari', 'devanagari'], ['noto-sans-tamil', 'tamil'], ['noto-sans-kannada', 'kannada'],
] as const
const cache = new Map<number, Font[]>()
function fonts(weight: 400 | 700) {
  let list = cache.get(weight)
  if (!list) {
    list = FONTS.map(([pkg, subset]) => {
      const dir = require.resolve(`@fontsource/${pkg}/package.json`).replace(/package\.json$/, 'files/')
      return fontkit.openSync(`${dir}${pkg}-${subset}-${weight}-normal.woff2`) as Font
    })
    cache.set(weight, list)
  }
  return list
}

/** Splits text into stretches one font can draw. Characters no font has are left out. */
function runs(text: string, weight: 400 | 700) {
  const out: { font: Font; text: string }[] = []
  for (const char of text) {
    const code = char.codePointAt(0)!
    const last = out.at(-1)
    const has = (f: Font) => f.hasGlyphForCodePoint(code)
    if (last && (char === ' ' || code > 0x7f) && has(last.font)) {
      last.text += char
      continue
    }
    const font = fonts(weight).find(has)
    if (!font) continue
    if (last?.font === font) last.text += char
    else out.push({ font, text: char })
  }
  return out
}

const measure = (text: string, size: number, weight: 400 | 700) =>
  runs(text, weight).reduce((w, r) => w + (r.font.layout(r.text).advanceWidth * size) / r.font.unitsPerEm, 0)

function draw(doc: PDFKit.PDFDocument, text: string, x: number, baseline: number, size: number, weight: 400 | 700, colour = '#000') {
  for (const run of runs(text, weight)) {
    const scale = size / run.font.unitsPerEm
    const { glyphs, positions } = run.font.layout(run.text)
    glyphs.forEach((glyph, i) => {
      const p = positions[i]!
      const path = glyph.path.toSVG()
      if (path) {
        doc.save().translate(x + p.xOffset * scale, baseline - p.yOffset * scale).scale(scale, -scale).path(path).fill(colour).restore()
      }
      x += p.xAdvance * scale
    })
  }
}

const WIDTH = 595.28
const MARGIN = 48
const centred = (doc: PDFKit.PDFDocument, text: string, baseline: number, size: number, weight: 400 | 700, colour?: string) =>
  draw(doc, text, (WIDTH - measure(text, size, weight)) / 2, baseline, size, weight, colour)

/** Largest size, on one or two lines, that fits the page width. */
function fitName(name: string) {
  const max = WIDTH - 2 * MARGIN
  const single = Math.min(54, (54 * max) / measure(name, 54, 700))
  const words = name.split(/\s+/)
  let best = { lines: [name], size: single }
  if (single >= 38) return best
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')]
    const size = Math.min(40, (40 * max) / Math.max(...lines.map((l) => measure(l, 40, 700))))
    if (size > best.size) best = { lines, size }
  }
  return best
}

export async function makePoster(shopName: string, url: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: 'Print order poster' } })
  const chunks: Buffer[] = []
  doc.on('data', (c: Buffer) => chunks.push(c))
  const finished = new Promise<void>((resolve, reject) => doc.on('end', resolve).on('error', reject))

  const name = runs(shopName, 700).some((r) => r.text.trim()) ? shopName.trim() : 'Print shop'
  const { lines, size } = fitName(name)
  if (lines.length === 1) centred(doc, lines[0]!, 118, size, 700)
  else lines.forEach((line, i) => centred(doc, line, 84 + i * 50, size, 700))
  centred(doc, 'Send your files to print from your phone', 168, 20, 400)

  // The QR is vector squares, so it stays sharp at any print size. Four empty modules around it.
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules
  const box = 360
  const module = box / (qr.size + 8)
  const left = (WIDTH - box) / 2
  const top = 192
  doc.lineWidth(3).roundedRect(left, top, box, box, 14).stroke('#000')
  for (let row = 0; row < qr.size; row++) {
    for (let col = 0; col < qr.size; col++) {
      if (qr.get(row, col)) doc.rect(left + (col + 4) * module, top + (row + 4) * module, module + 0.05, module + 0.05)
    }
  }
  doc.fill('#000')

  const steps = ['Scan', 'Upload', 'Tell us your order number']
  const stepSize = 25
  const blockLeft = (WIDTH - (44 + measure(steps[2]!, stepSize, 700))) / 2
  steps.forEach((step, i) => {
    const y = 604 + i * 46
    doc.circle(blockLeft + 14, y - 9, 16).fill('#000')
    draw(doc, String(i + 1), blockLeft + 14 - measure(String(i + 1), 19, 700) / 2, y - 2, 19, 700, '#fff')
    draw(doc, step, blockLeft + 44, y, stepSize, 700)
  })

  centred(doc, "Camera won't scan? Type this in your browser:", 754, 14, 400)
  const short = url.replace(/^https?:\/\//, '')
  centred(doc, short, 788, Math.min(24, (24 * (WIDTH - 2 * MARGIN)) / measure(short, 24, 700)), 700)
  doc.end()
  await finished
  return Buffer.concat(chunks)
}

export const makeQrPng = (url: string) =>
  QRCode.toBuffer(url, { errorCorrectionLevel: 'M', margin: 4, width: 1200 })
