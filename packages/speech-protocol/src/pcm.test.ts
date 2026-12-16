import { describe, expect, it } from 'vitest'
import { createResampler } from './pcm'

/** A ramp: every sample one more than the last, so interpolation is exact and easy to read. */
const ramp = (length: number, from = 0) => Int16Array.from({ length }, (_, i) => from + i)

function concat(chunks: Int16Array[]): number[] {
  return chunks.flatMap((chunk) => Array.from(chunk))
}

describe('createResampler', () => {
  it('turns 16 kHz into 24 kHz at the right length and values', () => {
    const resample = createResampler(16_000, 24_000)
    const out = resample(Int16Array.from([0, 30, 60, 90]))
    // Outputs fall at input positions 0, 2/3, 4/3, 2 and 8/3; the next, 10/3, needs the next chunk.
    expect(Array.from(out)).toEqual([0, 20, 40, 60, 80])
  })

  it('gives the same samples whether the stream comes whole or in uneven chunks', () => {
    const whole = createResampler(16_000, 24_000)(ramp(16_000))
    const chunked = createResampler(16_000, 24_000)
    const parts: Int16Array[] = []
    let start = 0
    for (const size of [1, 1600, 7, 0, 3333, 11059]) {
      parts.push(ramp(size, start))
      start += size
    }
    const pieces = parts.map((part) => chunked(part))
    expect(concat(pieces)).toEqual(Array.from(whole))
    expect(whole.length).toBe(23_999)
  })

  it('keeps exact time over a long stream', () => {
    const resample = createResampler(16_000, 24_000)
    let produced = 0
    // An hour of 100 ms chunks.
    for (let i = 0; i < 36_000; i += 1) produced += resample(new Int16Array(1_600)).length
    expect(produced).toBe(36_000 * 2_400 - 1)
  })
})
