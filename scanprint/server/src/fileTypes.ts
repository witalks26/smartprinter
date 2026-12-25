/** What may be uploaded, and how to recognise it from its contents. */
const OFFICE = 'application/vnd.openxmlformats-officedocument.'
export const FILE_TYPES = {
  pdf: { mime: 'application/pdf', preview: true },
  jpg: { mime: 'image/jpeg', preview: true },
  jpeg: { mime: 'image/jpeg', preview: true },
  png: { mime: 'image/png', preview: true },
  doc: { mime: 'application/msword', preview: false },
  docx: { mime: `${OFFICE}wordprocessingml.document`, preview: false },
  xls: { mime: 'application/vnd.ms-excel', preview: false },
  xlsx: { mime: `${OFFICE}spreadsheetml.sheet`, preview: false },
  ppt: { mime: 'application/vnd.ms-powerpoint', preview: false },
  pptx: { mime: `${OFFICE}presentationml.presentation`, preview: false },
} as const
export type Extension = keyof typeof FILE_TYPES

export function extensionOf(name: string): Extension | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name.trim())?.[1]?.toLowerCase()
  return ext && Object.hasOwn(FILE_TYPES, ext) ? (ext as Extension) : null
}

/** Drops path parts and control or direction-changing characters (they can disguise an extension). */
export function cleanName(name: string, ext: Extension) {
  const base = name
    .replace(/^.*[/\\]/, '')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '')
    .replace(/\.[^.]*$/, '')
    .trim()
  return `${[...base].slice(0, 100).join('') || 'file'}.${ext}`
}

const startsWith = (b: Buffer, ...bytes: number[]) => b.length >= bytes.length && bytes.every((v, i) => b[i] === v)

export function matchesType(bytes: Buffer, ext: Extension): boolean {
  switch (ext) {
    case 'pdf':
      // Some tools write a byte-order mark or blank line first.
      return /^(\u00ef\u00bb\u00bf)?\s{0,8}%PDF-/.test(bytes.toString('latin1', 0, 32))
    case 'jpg':
    case 'jpeg':
      return startsWith(bytes, 0xff, 0xd8, 0xff)
    case 'png':
      return startsWith(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    case 'doc':
      return oldOffice(bytes, 'WordDocument')
    case 'xls':
      return oldOffice(bytes, 'Workbook') || oldOffice(bytes, 'Book')
    case 'ppt':
      return oldOffice(bytes, 'PowerPoint Document')
    case 'docx':
      return newOffice(bytes, 'word/')
    case 'xlsx':
      return newOffice(bytes, 'xl/')
    case 'pptx':
      return newOffice(bytes, 'ppt/')
  }
}

/** Old Office files share one container; the stream name inside tells Word from Excel from an installer. */
function oldOffice(bytes: Buffer, stream: string) {
  return (
    startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1) &&
    bytes.includes(Buffer.from(`${stream}\0`, 'utf16le'))
  )
}

/** New Office files are ZIPs. A plain ZIP renamed to .docx lacks these entries. */
function newOffice(bytes: Buffer, folder: string) {
  const names = zipNames(bytes)
  return (
    names !== null &&
    names.includes('[Content_Types].xml') &&
    names.some((n) => n.startsWith(folder)) &&
    // Macros belong in .docm and friends, which are not accepted.
    !names.some((n) => /vbaProject\.bin$/i.test(n))
  )
}

function zipNames(b: Buffer): string[] | null {
  if (!startsWith(b, 0x50, 0x4b, 0x03, 0x04)) return null
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0 || end + 22 > b.length) return null
  const count = b.readUInt16LE(end + 10)
  let at = b.readUInt32LE(end + 16)
  const names: string[] = []
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return null
    const length = b.readUInt16LE(at + 28)
    names.push(b.toString('utf8', at + 46, at + 46 + length))
    at += 46 + length + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32)
  }
  return names
}
