import JSZip from 'jszip'
import { describe, expect, it, vi } from 'vitest'
import { ZipBombError } from '@/lib/file-parsers/ooxml-limits'

const { mockConvertToHtml, mockExtractRawText, mockParseOfficeText } = vi.hoisted(() => ({
  mockConvertToHtml: vi.fn(),
  mockExtractRawText: vi.fn(),
  mockParseOfficeText: vi.fn(),
}))

vi.mock('mammoth', () => ({
  default: {
    convertToHtml: mockConvertToHtml,
    extractRawText: mockExtractRawText,
    images: { imgElement: vi.fn() },
  },
}))
vi.mock('@/lib/file-parsers/officeparser-module', () => ({
  parseOfficeText: mockParseOfficeText,
}))

import { DocxParser } from '@/lib/file-parsers/docx-parser'
import {
  assertOoxmlArchiveWithinLimits,
  WORDPROCESSING_OOXML_LIMITS,
} from '@/lib/file-parsers/zip-guard'

describe('DocxParser.parseBuffer', () => {
  it('rejects a document of one-character elements before any parser expands it', async () => {
    const budget = WORDPROCESSING_OOXML_LIMITS.maxParsedMarkupBytes
    const zip = new JSZip()
    // One `<` per 3 KiB of budget: the wrapper's two tags put it just over.
    zip.file(
      'word/document.xml',
      `<w:document>${'<a/>'.repeat(Math.ceil(budget / 3072))}</w:document>`
    )
    const bomb = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 1 },
    })
    // Within every byte and ratio ceiling, so only the markup budget can reject it.
    expect(() => assertOoxmlArchiveWithinLimits(bomb)).not.toThrow()

    await expect(new DocxParser().parseBuffer(bomb)).rejects.toBeInstanceOf(ZipBombError)
    expect(mockConvertToHtml).not.toHaveBeenCalled()
    expect(mockExtractRawText).not.toHaveBeenCalled()
    expect(mockParseOfficeText).not.toHaveBeenCalled()
  })
})
