import { describe, expect, it } from 'vitest'
import { encodeNdjson, NdjsonDecodeError, NdjsonDecoder } from './ndjson'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('NdjsonDecoder', () => {
  it('reassembles values split across chunks, including inside a multi-byte character', () => {
    const wire = bytes(encodeNdjson({ data: 'é\nline' }) + encodeNdjson({ seq: 2 }))
    const decoder = new NdjsonDecoder()
    const values = [...wire].flatMap((byte) => decoder.push(Uint8Array.of(byte)))
    decoder.finish()
    expect(values).toEqual([{ data: 'é\nline' }, { seq: 2 }])
  })

  it('refuses a line longer than its bound instead of buffering it', () => {
    const decoder = new NdjsonDecoder(16)
    expect(() => decoder.push(bytes(`"${'x'.repeat(32)}`))).toThrow(NdjsonDecodeError)
  })

  it('measures the bound in bytes, so multi-byte characters cannot stretch it', () => {
    const line = `"${'€'.repeat(8)}"`
    expect(line.length).toBeLessThanOrEqual(16)
    expect(() => new NdjsonDecoder(16).push(bytes(`${line}\n`))).toThrow(NdjsonDecodeError)
    expect(() => new NdjsonDecoder(16).push(bytes(line))).toThrow(NdjsonDecodeError)
  })

  it('treats a stream that ends mid-line as truncated', () => {
    const decoder = new NdjsonDecoder()
    decoder.push(bytes('{"type":"exit"'))
    expect(() => decoder.finish()).toThrow(NdjsonDecodeError)
  })

  it('rejects a line that is not JSON', () => {
    expect(() => new NdjsonDecoder().push(bytes('not json\n'))).toThrow(NdjsonDecodeError)
  })

  it('rejects a line that is not UTF-8 as malformed', () => {
    const line = Uint8Array.of(0x22, 0xff, 0x22, 0x0a)
    expect(() => new NdjsonDecoder().push(line)).toThrow(NdjsonDecodeError)
  })
})
