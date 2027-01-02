import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { acquire, settle } = vi.hoisted(() => ({ acquire: vi.fn(), settle: vi.fn() }))
vi.mock('@/lib/core/rate-limiter/provider-capacity', () => ({ acquireProviderCapacity: acquire }))

import { ProviderCapacityDeferredError } from '@/lib/core/rate-limiter/provider-capacity-error'
import { isRateLimitError } from '@/lib/knowledge/documents/utils'
import { fetchGitHubWithRetry } from '@/connectors/github/request'

const URL = 'https://api.github.com/repos/example/repository/git/blobs/blob-id'
/** A body this long is handed over unread, so the caller's own read is what these cases see. */
const UNREAD_BODY = { 'content-length': String(64 * 1024 * 1024) }
const OPTIONS = { headers: { Authorization: 'Bearer private-token' } }

describe('GitHub coordinated requests', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_800_000_000_000)
    settle.mockImplementation(async (_outcome, retryAfterMs = 0) => retryAfterMs)
    acquire.mockResolvedValue({ settle })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds the credential lease until the streamed body is consumed and observes successful exhaustion', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('complete content', {
            headers: {
              ...UNREAD_BODY,
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': '1800003600',
            },
          })
      )
    )
    const response = await fetchGitHubWithRetry(URL, OPTIONS)
    expect(settle).not.toHaveBeenCalled()
    expect(await response.text()).toBe('complete content')
    expect(settle).toHaveBeenCalledWith('success', undefined, {
      remaining: 0,
      resetAt: 1_800_003_601_000,
    })
    expect(acquire.mock.calls[0]?.[0]).toMatchObject({
      providerId: 'github-rest',
      config: { maxConcurrent: 1 },
    })
    expect(acquire.mock.calls[0]?.[0].scope).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(acquire.mock.calls)).not.toContain('private-token')
  })

  it('does not leak a lease when a caller abandons its body until the deadline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new ReadableStream(), { headers: UNREAD_BODY }))
    )
    const controller = new AbortController()
    await fetchGitHubWithRetry(URL, { ...OPTIONS, signal: controller.signal })
    controller.abort()
    await Promise.resolve()
    expect(settle).toHaveBeenCalledOnce()
  })

  it.each([403, 429])(
    'shares a %i primary throttle and defers without another provider request',
    async (status) => {
      const fetchMock = vi.fn(
        async () =>
          new Response('{}', {
            status,
            headers: {
              'retry-after': '1',
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': '1800003600',
            },
          })
      )
      vi.stubGlobal('fetch', fetchMock)
      const error = await fetchGitHubWithRetry(URL, OPTIONS).catch((error: unknown) => error)
      expect(error).toMatchObject({ name: 'GitHubRequestDeferredError', retryAfterMs: 3_601_000 })
      expect(isRateLimitError(error)).toBe(true)
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(settle).toHaveBeenCalledWith('rate_limit', 3_601_000, {
        remaining: 0,
        resetAt: 1_800_003_601_000,
      })
    }
  )

  it('shares secondary throttles identified only by the JSON message', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: 'You have exceeded a secondary rate limit.' }), {
          status: 403,
        })
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchGitHubWithRetry(URL, OPTIONS)).rejects.toMatchObject({
      retryAfterMs: 60_000,
      rateLimited: true,
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(settle).toHaveBeenCalledWith('rate_limit', 60_000, undefined)
  })

  it('preserves ordinary authorization failures without imposing a provider cooldown', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
            status: 403,
          })
      )
    )
    const response = await fetchGitHubWithRetry(URL, OPTIONS)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ message: 'Resource not accessible by integration' })
    expect(settle).toHaveBeenCalledWith('failure', undefined, undefined)
  })

  it('preserves unavailable admission storage as infrastructure pressure rather than an upstream rate limit', async () => {
    acquire.mockRejectedValue(
      new ProviderCapacityDeferredError('admission_unavailable', { retryAfterMs: 5000 })
    )
    const error = await fetchGitHubWithRetry(URL, OPTIONS).catch((error: unknown) => error)
    expect(error).toMatchObject({
      reason: 'admission_unavailable',
      providerId: 'github-rest',
      retryAfterMs: 5000,
    })
    expect(isRateLimitError(error)).toBe(false)
  })

  it('fails closed if publishing quota feedback becomes unavailable', async () => {
    settle.mockRejectedValue(new Error('storage unavailable'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('content'))
    )
    const response = await fetchGitHubWithRetry(URL, OPTIONS)
    await expect(response.text()).rejects.toMatchObject({
      name: 'GitHubRequestDeferredError',
      retryAfterMs: 5000,
    })
  })
})
