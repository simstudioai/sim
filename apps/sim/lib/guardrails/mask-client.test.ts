import { resetUrlsMock, urlsMockFns } from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { hybridAuthMockFns } from '@sim/testing/mocks/hybrid-auth.mock'
import { utilsHelpersMock, utilsHelpersMockFns } from '@sim/testing/mocks/utils-helpers.mock'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

afterAll(resetUrlsMock)

const mockToken = authInternalMockFns.mockGenerateInternalToken

const mockBaseUrl = urlsMockFns.mockGetInternalApiBaseUrl

vi.mock('@/lib/auth/internal', () => authInternalMock)
vi.mock('@sim/utils/helpers', () => utilsHelpersMock)

import { maskPIIBatchViaHttp, PiiMaskMemo } from '@/lib/guardrails/mask-client'
import { POST as maskBatchRoute } from '@/app/api/guardrails/mask-batch/route'

const mockSleep = utilsHelpersMockFns.mockSleep

describe('maskPIIBatchViaHttp', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  const PLACEHOLDER = '[FAILED]'
  const CHUNK_SIZE = 2000
  const CONCURRENCY = 64
  /**
   * Fills every concurrent slot with chunks the service fails, then queues two more
   * chunks (`'queued…'`) that it would mask if they were ever sent. Every string is
   * distinct, since repeated strings are sent once.
   */
  const failingThenQueued = () => [
    ...Array.from({ length: CHUNK_SIZE * CONCURRENCY }, (_, i) => `failing${i}`),
    ...Array.from({ length: CHUNK_SIZE + 1 }, (_, i) => `queued${i}`),
  ]

  beforeEach(() => {
    mockToken.mockResolvedValue('tok')
    mockBaseUrl.mockReturnValue('http://app.internal:3000')
    fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
      const { texts } = JSON.parse(init.body) as { texts: string[] }
      return new Response(JSON.stringify({ masked: texts.map((t) => `M(${t})`) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  it('splits by count into multiple requests, preserving global order', async () => {
    const texts = Array.from({ length: 5000 }, (_, i) => `t${i}`)

    const { masked: out } = await maskPIIBatchViaHttp(texts, [])

    expect(out).toHaveLength(5000)
    expect(out[0]).toBe('M(t0)')
    expect(out[4999]).toBe('M(t4999)')
    expect(fetchMock).toHaveBeenCalledTimes(3) // 2000-per-request cap
  })

  it('throws immediately on a deterministic 4xx without retrying', async () => {
    fetchMock.mockResolvedValueOnce(new Response('bad request', { status: 400 }))

    await expect(maskPIIBatchViaHttp(['a'], [])).rejects.toThrow(/mask-batch request failed/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mockSleep).not.toHaveBeenCalled()
  })

  it('retries a transient 5xx with backoff and then succeeds', async () => {
    fetchMock.mockResolvedValueOnce(new Response('deploying', { status: 503 }))

    const { masked } = await maskPIIBatchViaHttp(['a'], [])

    expect(masked).toEqual(['M(a)'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mockSleep).toHaveBeenCalledTimes(1)
  })

  it('gives up after the retry budget is exhausted on a persistent 5xx', async () => {
    fetchMock.mockImplementation(async () => new Response('down', { status: 503 }))

    await expect(maskPIIBatchViaHttp(['a'], [])).rejects.toThrow(/mask-batch request failed/)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(mockSleep).toHaveBeenCalledTimes(2)
  })

  describe('with a failed-chunk placeholder', () => {
    const serviceFailingWith = (status: number) =>
      fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
        const { texts } = JSON.parse(init.body) as { texts: string[] }
        if (!texts[0].startsWith('queued')) return new Response('failed', { status })
        return Response.json({ masked: texts.map((t) => `M(${t})`) })
      })

    it('scrubs queued chunks without sending them once an outage outlives its retries', async () => {
      serviceFailingWith(503)

      const { masked } = await maskPIIBatchViaHttp(failingThenQueued(), [], undefined, undefined, {
        failedChunkPlaceholder: PLACEHOLDER,
      })

      expect(masked.every((value) => value === PLACEHOLDER)).toBe(true)
    })

    it('still masks queued chunks after a persistent 500, which is not an outage', async () => {
      serviceFailingWith(500)

      const { masked } = await maskPIIBatchViaHttp(failingThenQueued(), [], undefined, undefined, {
        failedChunkPlaceholder: PLACEHOLDER,
      })

      expect(masked.slice(0, CHUNK_SIZE * CONCURRENCY).every((v) => v === PLACEHOLDER)).toBe(true)
      expect(masked.slice(CHUNK_SIZE * CONCURRENCY).every((v, i) => v === `M(queued${i})`)).toBe(
        true
      )
    })
  })

  it('does not retry a null 200 body (deterministic, not a transient TypeError)', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('null', { status: 200, headers: { 'content-type': 'application/json' } })
    )

    await expect(maskPIIBatchViaHttp(['a'], [])).rejects.toThrow(/unexpected result/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mockSleep).not.toHaveBeenCalled()
  })

  it('sends each distinct string once and returns its result at every occurrence', async () => {
    const { masked } = await maskPIIBatchViaHttp(['a', 'b', 'a', 'a', 'b'], [])

    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).texts)).toEqual([
      ['a', 'b'],
    ])
    expect(masked).toEqual(['M(a)', 'M(b)', 'M(a)', 'M(a)', 'M(b)'])
  })

  it('counts every occurrence of a scrubbed string', async () => {
    fetchMock.mockResolvedValueOnce(new Response('rejected', { status: 422 }))

    const { masked, scrubbedCount } = await maskPIIBatchViaHttp(
      ['a', 'a', 'a'],
      [],
      undefined,
      undefined,
      { failedChunkPlaceholder: '[FAILED]' }
    )

    expect(masked).toEqual(['[FAILED]', '[FAILED]', '[FAILED]'])
    expect(scrubbedCount).toBe(3)
  })

  describe('with a memo', () => {
    it('reuses earlier results without sending them, and records new ones', async () => {
      const memo = new PiiMaskMemo()
      await maskPIIBatchViaHttp(['a'], [], undefined, undefined, { memo })

      const { masked } = await maskPIIBatchViaHttp(['a', 'b'], [], undefined, undefined, { memo })
      await maskPIIBatchViaHttp(['b'], [], undefined, undefined, { memo })

      expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).texts)).toEqual([
        ['a'],
        ['b'],
      ])
      expect(masked).toEqual(['M(a)', 'M(b)'])
    })

    it('never records a scrubbed string, so the next call masks it', async () => {
      const memo = new PiiMaskMemo()
      fetchMock.mockResolvedValueOnce(new Response('rejected', { status: 422 }))
      await maskPIIBatchViaHttp(['a'], [], undefined, undefined, {
        failedChunkPlaceholder: '[FAILED]',
        memo,
      })

      const { masked } = await maskPIIBatchViaHttp(['a'], [], undefined, undefined, { memo })

      expect(masked).toEqual(['M(a)'])
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })
  })

  describe('through the real mask-batch route', () => {
    let presidioTexts: string[][]
    let presidioPriorities: unknown[]

    beforeEach(() => {
      presidioTexts = []
      presidioPriorities = []
      hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({ success: true })
      fetchMock.mockImplementation(
        async (url: string, init: { body: string; headers: Record<string, string> }) => {
          if (url.startsWith('http://app.internal:3000')) {
            return maskBatchRoute(
              new NextRequest(url, { method: 'POST', body: init.body, headers: init.headers }),
              createRouteContext({})
            )
          }
          const { texts, priority } = JSON.parse(init.body) as {
            texts: string[]
            priority?: unknown
          }
          presidioTexts.push(texts)
          presidioPriorities.push(priority)
          return Response.json({
            texts: texts.map((t) => t.replace('ada@example.com', '<EMAIL>')),
          })
        }
      )
    })

    it('masks a chunk whose strings carry a NUL instead of failing the whole chunk', async () => {
      const { masked, scrubbedCount } = await maskPIIBatchViaHttp(
        ['mail ada@example.com\u0000end', 'plain text'],
        ['EMAIL_ADDRESS'],
        undefined,
        undefined,
        { failedChunkPlaceholder: '[FAILED]' }
      )

      expect(scrubbedCount).toBe(0)
      expect(masked).toEqual(['mail <EMAIL>\uFFFDend', 'plain text'])
    })

    it('sends a chunk that outlasted the Presidio load balancer once, and still masks queued chunks', async () => {
      const presidioCalls = vi.fn()
      fetchMock.mockImplementation(
        async (url: string, init: { body: string; headers: Record<string, string> }) => {
          if (url.startsWith('http://app.internal:3000')) {
            return maskBatchRoute(
              new NextRequest(url, { method: 'POST', body: init.body, headers: init.headers }),
              createRouteContext({})
            )
          }
          const { texts } = JSON.parse(init.body) as { texts: string[] }
          presidioCalls(texts[0])
          if (texts[0].startsWith('failing')) {
            return new Response('Gateway Time-out', { status: 504 })
          }
          return Response.json({ texts: texts.map((t) => `M(${t})`) })
        }
      )

      const { masked } = await maskPIIBatchViaHttp(failingThenQueued(), [], undefined, undefined, {
        failedChunkPlaceholder: PLACEHOLDER,
      })

      expect(presidioCalls).toHaveBeenCalledTimes(CONCURRENCY + 2)
      expect(mockSleep).not.toHaveBeenCalled()
      expect(masked.slice(0, CHUNK_SIZE * CONCURRENCY).every((v) => v === PLACEHOLDER)).toBe(true)
      expect(masked.slice(CHUNK_SIZE * CONCURRENCY).every((v, i) => v === `M(queued${i})`)).toBe(
        true
      )
    })

    it('forwards the priority to Presidio', async () => {
      await maskPIIBatchViaHttp(['a'], [], undefined, undefined, { priority: 'background' })
      await maskPIIBatchViaHttp(['b'], [])

      expect(presidioPriorities).toEqual(['background', undefined])
    })

    it('sends text without a NUL to Presidio unchanged', async () => {
      const text = 'mail ada@example.com \u{1F600} done'

      const { masked } = await maskPIIBatchViaHttp([text], ['EMAIL_ADDRESS'])

      expect(presidioTexts).toEqual([[text]])
      expect(masked).toEqual(['mail <EMAIL> \u{1F600} done'])
    })
  })
})

describe('maskPIIBatchViaHttp with PII_MASK_CHUNK_CONCURRENCY set', () => {
  afterEach(() => {
    resetEnvMock()
    vi.resetModules()
  })

  it('masks when the deployment sets the chunk concurrency (env values arrive as strings)', async () => {
    mockToken.mockResolvedValue('tok')
    mockBaseUrl.mockReturnValue('http://app.internal:3000')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const { texts } = JSON.parse(init.body) as { texts: string[] }
        return new Response(JSON.stringify({ masked: texts.map((t) => `M(${t})`) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      })
    )
    setEnv({ PII_MASK_CHUNK_CONCURRENCY: '8' })
    vi.resetModules()
    const { maskPIIBatchViaHttp: maskWithConfiguredConcurrency } =
      await import('@/lib/guardrails/mask-client')

    const { masked } = await maskWithConfiguredConcurrency(['a', 'b'], [])

    expect(masked).toEqual(['M(a)', 'M(b)'])
  })
})
