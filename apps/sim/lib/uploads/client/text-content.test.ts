import { describe, expect, it } from 'vitest'
import {
  MAX_TEXT_PREVIEW_BYTES,
  readFileText,
  readResponseSample,
  restoreByteOrderMark,
  sampleKind,
  TEXT_PREVIEW_SIZE_MESSAGE,
} from '@/lib/uploads/client/text-content'

describe('bounded file text decoding', () => {
  it('preserves Unicode split between network chunks and original line endings', async () => {
    const bytes = new TextEncoder().encode('Café 你好\r\nKEY=value\n')
    const response = new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
          controller.close()
        },
      })
    )
    await expect(readFileText(response)).resolves.toEqual({
      text: 'Café 你好\r\nKEY=value\n',
      encoding: 'utf-8',
    })
  })

  it('reports a byte order mark apart from the text, so JSON still parses', async () => {
    const file = await readFileText(new Response('\uFEFF{"a":1}'))
    expect(file.encoding).toBe('utf-8-bom')
    expect(JSON.parse(file.text)).toEqual({ a: 1 })
    expect(restoreByteOrderMark(file.text, file.encoding)).toBe('\uFEFF{"a":1}')
  })

  it.each([
    ['Windows-1252', [0x43, 0x61, 0x66, 0xe9]],
    ['UTF-16 LE', [0xff, 0xfe, 0x43, 0, 0x61, 0, 0x66, 0, 0xe9, 0]],
    ['UTF-16 BE', [0xfe, 0xff, 0, 0x43, 0, 0x61, 0, 0x66, 0, 0xe9]],
  ])('reads %s legibly and marks it unsupported', async (_name, bytes) => {
    await expect(readFileText(new Response(Uint8Array.from(bytes)))).resolves.toEqual({
      text: 'Café',
      encoding: 'unsupported',
    })
  })

  it('marks UTF-16 without a byte order mark unsupported, though its bytes are valid UTF-8', async () => {
    const bytes = Uint8Array.from([0x43, 0, 0x61, 0, 0x66, 0])
    await expect(readFileText(new Response(bytes))).resolves.toEqual({
      text: 'Caf',
      encoding: 'unsupported',
    })
  })

  it('keeps UTF-8 text that holds a NUL character editable', async () => {
    await expect(readFileText(new Response('order\0paid\n'))).resolves.toEqual({
      text: 'order\0paid\n',
      encoding: 'utf-8',
    })
  })

  it('does not show the byte order mark of a damaged UTF-8 file as text', async () => {
    const bytes = Uint8Array.of(0xef, 0xbb, 0xbf, 0x61, 0xff)
    await expect(readFileText(new Response(bytes))).resolves.toEqual({
      text: 'a\uFFFD',
      encoding: 'unsupported',
    })
  })

  it('keeps the rest of a UTF-8 file legible when it was cut inside a character', async () => {
    const bytes = new TextEncoder().encode('Café 你好').slice(0, -1)
    await expect(readFileText(new Response(bytes))).resolves.toEqual({
      text: 'Café 你\uFFFD',
      encoding: 'unsupported',
    })
  })

  it('cancels an oversized response before pulling any body bytes', async () => {
    let pulled = false
    let cancelled = false
    const response = new Response(
      new ReadableStream(
        {
          pull(controller) {
            pulled = true
            controller.enqueue(Uint8Array.of(65))
            controller.close()
          },
          cancel() {
            cancelled = true
          },
        },
        { highWaterMark: 0 }
      ),
      { headers: { 'content-length': String(MAX_TEXT_PREVIEW_BYTES + 1) } }
    )
    await expect(readFileText(response)).rejects.toThrow(TEXT_PREVIEW_SIZE_MESSAGE)
    expect(pulled).toBe(false)
    expect(cancelled).toBe(true)
  })

  it.each([undefined, '1'])(
    'bounds a stream with content-length %s and releases it',
    async (length) => {
      let chunks = 0
      let cancelled = false
      const response = new Response(
        new ReadableStream(
          {
            pull(controller) {
              chunks += 1
              controller.enqueue(new Uint8Array(MAX_TEXT_PREVIEW_BYTES / 5).fill(65))
              if (chunks === 8) controller.close()
            },
            cancel() {
              cancelled = true
            },
          },
          { highWaterMark: 0 }
        ),
        { headers: length ? { 'content-length': length } : {} }
      )
      await expect(readFileText(response)).rejects.toThrow(TEXT_PREVIEW_SIZE_MESSAGE)
      expect(chunks).toBe(6)
      expect(cancelled).toBe(true)
      expect(response.body?.locked).toBe(false)
    }
  )

  it.each([undefined, 'gzip'])(
    'accepts the exact decoded limit with encoding %s',
    async (encoding) => {
      const headers = new Headers({
        'content-length': String(MAX_TEXT_PREVIEW_BYTES + (encoding ? 100 : 0)),
      })
      if (encoding) headers.set('content-encoding', encoding)
      await expect(
        readFileText(new Response('a'.repeat(MAX_TEXT_PREVIEW_BYTES), { headers }))
      ).resolves.toHaveProperty('text.length', MAX_TEXT_PREVIEW_BYTES)
    }
  )

  it('accepts empty responses', async () => {
    await expect(readFileText(new Response(null))).resolves.toEqual({ text: '', encoding: 'utf-8' })
  })
})

describe('telling text from binary by a file sample', () => {
  it.each([
    ['UTF-8 subtitles', new TextEncoder().encode('1\n00:00:01,000 --> 00:00:02,000\nCafé\n')],
    ['Windows-1252 text', Uint8Array.from([0x43, 0x61, 0x66, 0xe9])],
    ['UTF-16 LE text', Uint8Array.from([0xff, 0xfe, 0x43, 0])],
    ['UTF-16 BE text', Uint8Array.from([0xfe, 0xff, 0, 0x43])],
  ])('reads %s as text', (_name, sample) => {
    expect(sampleKind(sample)).toBe('text')
  })

  it.each([
    ['an archive', [0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]],
    ['an empty archive', [0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0]],
  ])('reads %s as a zip', (_name, bytes) => {
    expect(sampleKind(Uint8Array.from(bytes))).toBe('zip')
  })

  it('reads other data with NUL bytes as binary', () => {
    expect(sampleKind(Uint8Array.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x0f]))).toBe('binary')
  })

  it('stops reading at the limit and cancels the rest of the body', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(4096).fill(0x61))
      },
      cancel() {
        cancelled = true
      },
    })

    const sample = await readResponseSample(new Response(body), 10_000)

    expect(sample.byteLength).toBe(10_000)
    expect(cancelled).toBe(true)
  })

  it('returns only the bytes a body shorter than the limit holds', async () => {
    const sample = await readResponseSample(new Response('abc'), 8192)

    expect(sample.byteLength).toBe(3)
  })
})
