import { describe, expect, it, vi } from 'vitest'
import { backoffWithJitter, parseRetryAfter } from './retry'

/** Pins the jitter draw: 0 is its low end, just under 2^32 its high end. */
function drawJitter(value: number) {
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
    if (array instanceof Uint32Array) array[0] = value
    return array
  })
}

describe('backoffWithJitter', () => {
  it('never waits longer than maxMs, however high the jitter draws at the cap', () => {
    drawJitter(0xffffffff)
    expect(backoffWithJitter(10, null, { baseMs: 500, maxMs: 2000 })).toBeLessThanOrEqual(2000)
  })

  it('still spreads a delay below the cap both ways', () => {
    drawJitter(0)
    expect(backoffWithJitter(1, null, { baseMs: 1000, maxMs: 30_000 })).toBe(800)
    drawJitter(0xffffffff)
    expect(backoffWithJitter(1, null, { baseMs: 1000, maxMs: 30_000 })).toBeCloseTo(1200, 0)
  })
})

describe('parseRetryAfter', () => {
  it('leaves malformed numeric hints to the caller backoff', () => {
    for (const value of ['-1', '-40', '0x10', '1, 5', '1e2']) {
      expect(parseRetryAfter(value)).toBeNull()
    }
  })

  it('preserves delta seconds, fractional waits and the delay cap', () => {
    expect(parseRetryAfter('0')).toBe(0)
    expect(parseRetryAfter(' 1.25 ')).toBe(1250)
    expect(parseRetryAfter('45')).toBe(30_000)
    expect(parseRetryAfter('45', Number.POSITIVE_INFINITY)).toBe(45_000)
  })

  it('still reads HTTP dates', () => {
    const later = new Date(Date.now() + 120_000).toUTCString()
    expect(parseRetryAfter(later, 5000)).toBe(5000)
    expect(parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT')).toBe(0)
  })
})
