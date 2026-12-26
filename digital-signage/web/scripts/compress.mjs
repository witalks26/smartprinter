// Compresses once at build time, so slow phones get small files and the server does no extra work.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'

const dir = new URL('../dist/', import.meta.url).pathname
for (const name of readdirSync(dir, { recursive: true })) {
  const path = join(dir, name)
  if (!/\.(js|css|html|svg|wasm)$/.test(name) || statSync(path).size < 1024) continue
  const data = readFileSync(path)
  writeFileSync(`${path}.br`, brotliCompressSync(data))
  writeFileSync(`${path}.gz`, gzipSync(data, { level: 9 }))
}
