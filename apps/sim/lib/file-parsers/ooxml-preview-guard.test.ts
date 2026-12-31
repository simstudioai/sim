import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { ZipBombError } from '@/lib/file-parsers/ooxml-limits'
import { assertOoxmlPreviewWithinLimits } from '@/lib/file-parsers/ooxml-preview-guard'

async function buildZip(entries: Record<string, string>): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types/>')
  for (const [name, content] of Object.entries(entries)) {
    zip.file(name, content)
  }
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
}

const TINY_LIMITS = {
  maxTotalUncompressedBytes: 1024 * 1024,
  maxEntryUncompressedBytes: 100_000,
}

describe('assertOoxmlPreviewWithinLimits', () => {
  it('names an encrypted or older file and a damaged one in plain words', async () => {
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])
    await expect(assertOoxmlPreviewWithinLimits(ole2)).rejects.toThrow(/password-protected/)
    await expect(assertOoxmlPreviewWithinLimits(ole2.buffer)).rejects.toThrow(/password-protected/)
    const damaged = (await buildZip({ 'word/document.xml': 'x' })).slice(0, 40)
    await expect(assertOoxmlPreviewWithinLimits(damaged)).rejects.toThrow(/damaged/)
    const otherZip = await new JSZip().file('a.txt', 'a').generateAsync({ type: 'arraybuffer' })
    await expect(assertOoxmlPreviewWithinLimits(otherZip)).rejects.toThrow(/not an Office file/)
  })

  it('rejects an archive whose single part exceeds the per-entry limit', async () => {
    const data = await buildZip({ 'word/document.xml': 'A'.repeat(200_000) })
    await expect(assertOoxmlPreviewWithinLimits(data, TINY_LIMITS)).rejects.toBeInstanceOf(
      ZipBombError
    )
  })

  it('rejects an archive whose summed parts exceed the total limit', async () => {
    const data = await buildZip({
      'a.xml': 'A'.repeat(60_000),
      'b.xml': 'B'.repeat(60_000),
      'c.xml': 'C'.repeat(60_000),
    })
    await expect(
      assertOoxmlPreviewWithinLimits(data, {
        maxTotalUncompressedBytes: 100_000,
        maxEntryUncompressedBytes: 1024 * 1024,
      })
    ).rejects.toBeInstanceOf(ZipBombError)
  })
})
