import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'

function retryDelayFor(error: unknown): number {
  const retryDelay = getQueryClient().getDefaultOptions().queries?.retryDelay
  if (typeof retryDelay !== 'function') throw new Error('Expected a retry delay function')
  return retryDelay(0, error as Error)
}

function rateLimited(body: unknown) {
  return new ApiClientError({ status: 429, message: 'Rate limit exceeded', body })
}

describe('query retry delay', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    [
      'an internal route',
      (resetAt: number) => ({ error: 'Rate limit exceeded', retryAfter: resetAt }),
    ],
    [
      'a v2 route',
      (resetAt: number) => ({
        error: {
          code: 'RATE_LIMITED',
          message: 'API rate limit exceeded',
          details: { retryAfter: new Date(resetAt).toISOString() },
        },
      }),
    ],
  ])('waits for the reset time a 429 from %s names', (_surface, body) => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z'), toFake: ['Date'] })

    expect(retryDelayFor(rateLimited(body(Date.now() + 30_000)))).toBe(30_000)
  })

  it('waits a fixed while for a 429 that names no reset time', () => {
    expect(retryDelayFor(rateLimited({ error: 'Options temporarily unavailable' }))).toBe(5_000)
  })

  it('keeps the default one-second first retry for other failures', () => {
    expect(
      retryDelayFor(new ApiClientError({ status: 502, message: 'Bad gateway', body: {} }))
    ).toBe(1_000)
  })
})
