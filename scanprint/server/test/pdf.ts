import PDFKit from 'pdfkit'

export function PDFDocument(pages: number, userPassword?: string): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFKit({ size: 'A4', autoFirstPage: false, userPassword })
    const chunks: Buffer[] = []
    doc.on('data', (c: Buffer) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks)))
    for (let i = 1; i <= pages; i++) doc.addPage().fontSize(48).text(`Page ${i}`)
    doc.end()
  })
}
