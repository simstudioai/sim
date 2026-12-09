import { describe, expect, it } from 'vitest'
import { PptxParser } from '@/lib/file-parsers/pptx-parser'

const LEGACY_OLE_BUFFER = Buffer.concat([
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  Buffer.alloc(2048),
])

describe('PptxParser', () => {
  it('preserves cancellation instead of classifying the container', async () => {
    const controller = new AbortController()
    const abortError = new DOMException('The operation was aborted', 'AbortError')
    controller.abort(abortError)

    await expect(
      new PptxParser().parseBuffer(LEGACY_OLE_BUFFER, { signal: controller.signal })
    ).rejects.toBe(abortError)
  })
})
