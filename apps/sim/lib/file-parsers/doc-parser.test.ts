import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { DocParser } from '@/lib/file-parsers/doc-parser'
import { ZipBombError } from '@/lib/file-parsers/ooxml-limits'

const CENTRAL_DIRECTORY_HEADER_SIGNATURE = 0x02014b50

/**
 * Build a small OOXML-shaped archive whose central directory *declares* a huge
 * uncompressed size. The guard reads declared sizes without inflating anything,
 * so this reproduces a zip bomb's central directory at a few hundred bytes.
 */
async function buildDeclaredOversizeArchive(declaredUncompressedBytes: number): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('word/document.xml', '<w:document><w:body>A</w:body></w:document>')
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })

  for (let offset = 0; offset + 28 <= buffer.length; offset++) {
    if (buffer.readUInt32LE(offset) === CENTRAL_DIRECTORY_HEADER_SIGNATURE) {
      buffer.writeUInt32LE(declaredUncompressedBytes, offset + 24)
      return buffer
    }
  }
  throw new Error('No central directory header found in generated archive')
}

describe('DocParser.parseBuffer', () => {
  it('rejects a ZIP-shaped .doc whose declared expanded size exceeds the cap', async () => {
    const bomb = await buildDeclaredOversizeArchive(2 * 1024 * 1024 * 1024)

    await expect(new DocParser().parseBuffer(bomb)).rejects.toBeInstanceOf(ZipBombError)
  })
})
