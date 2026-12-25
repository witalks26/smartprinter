// pdf.js loads these at run time: decoders for scanned pages, character maps and stand-in fonts.
import { cpSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const from = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
const to = new URL('../public/pdfjs/', import.meta.url).pathname
rmSync(to, { recursive: true, force: true })
for (const dir of ['wasm', 'cmaps', 'standard_fonts', 'iccs']) cpSync(join(from, dir), join(to, dir), { recursive: true })
