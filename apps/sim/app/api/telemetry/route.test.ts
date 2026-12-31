import { createRouteContext } from '@sim/testing/helpers/http'
import { rateLimiterMock } from '@sim/testing/mocks/rate-limiter.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)

import { POST } from '@/app/api/telemetry/route'

interface ForwardedSpan {
  name: string
  startTimeUnixNano: number
  endTimeUnixNano: number
  attributes: Array<{ key: string; value: { stringValue: string } }>
}

const collector = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))

function forwardedSpans(): ForwardedSpan[] {
  expect(collector).toHaveBeenCalledTimes(1)
  return JSON.parse(collector.mock.calls[0][1].body).resourceSpans[0].scopeSpans[0].spans
}

function postBatch(events: unknown[]) {
  return POST(
    createMockRequest('POST', { category: 'batch', action: 'client_events', events, timestamp: 1 }),
    createRouteContext({})
  )
}

beforeEach(() => {
  vi.stubEnv('NEXT_TELEMETRY_DISABLED', '')
  vi.stubEnv('TELEMETRY_ENDPOINT', 'https://collector.test/v1/traces')
  vi.stubGlobal('fetch', collector)
})

describe('POST /api/telemetry', () => {
  it('forwards each batched event as its own span, timed by its duration', async () => {
    const res = await postBatch([
      {
        category: 'performance',
        action: 'navigation',
        label: 'push',
        durationMs: 1500,
        route: '/workspace/[workspaceId]/settings/[section]',
      },
      { category: 'error', action: 'unhandled_error', message: 'Boom', route: '/cli/auth' },
    ])

    expect(res.status).toBe(200)
    const [navigation, error] = forwardedSpans()
    expect(navigation.name).toBe(
      'performance.navigation push /workspace/[workspaceId]/settings/[section]'
    )
    expect(navigation.endTimeUnixNano - navigation.startTimeUnixNano).toBeCloseTo(1500 * 1e6, -4)
    expect(navigation.attributes).toContainEqual({
      key: 'durationMs',
      value: { stringValue: '1500' },
    })
    expect(error.name).toBe('error.unhandled_error /cli/auth')
  })

  it('drops only the batched events that fail validation', async () => {
    const res = await postBatch([
      { category: 'performance', action: 'web_vital', label: 'CLS', value: 'not a number' },
      { category: 'performance', action: 'navigation', route: '/workspace/ws-123/logs' },
      { category: 'performance', action: 'web_vital', label: 'any text for a span name' },
      { category: 'performance', action: 'any text for a span name', durationMs: 1 },
      { category: 'page_view', action: 'web_vital', durationMs: 1 },
      { category: 'performance', action: 'web_vital', label: 'INP', durationMs: 240 },
    ])

    expect(res.status).toBe(200)
    expect(forwardedSpans().map((span) => span.name)).toEqual(['performance.web_vital INP'])
  })

  it('forwards only known fields, so a raw page path from an older tab never leaves', async () => {
    await postBatch([
      {
        category: 'error',
        action: 'unhandled_error',
        message: 'Boom',
        url: '/workspace/ws-123/w/wf-456',
        timestamp: 1,
      },
    ])

    const [span] = forwardedSpans()
    expect(span.attributes.map((attribute) => attribute.key)).toEqual([
      'category',
      'action',
      'message',
    ])
    expect(JSON.stringify(span)).not.toContain('ws-123')
  })

  it('reports error text without the URLs, emails, paths and ids in it', async () => {
    await postBatch([
      {
        category: 'error',
        action: 'unhandled_error',
        message:
          'Load failed for https://sim.example/x?id=1 while jane@example.com opened /workspace/ws-123/w/wf-456',
      },
    ])

    const [span] = forwardedSpans()
    expect(span.attributes).toContainEqual({
      key: 'message',
      value: { stringValue: 'Load failed for {url} while {email} opened {path}' },
    })
  })

  it('keeps an error whose text mentions a token, with the secret itself redacted', async () => {
    await postBatch([
      {
        category: 'error',
        action: 'unhandled_error',
        message: 'Invalid token for Authorization: Bearer placeholder-token-value',
      },
    ])

    const [span] = forwardedSpans()
    const message = span.attributes.find((attribute) => attribute.key === 'message')
    expect(message?.value.stringValue).toMatch(/^Invalid token for /)
    expect(message?.value.stringValue).not.toContain('placeholder-token-value')
  })

  it('forwards nothing when no batched event is valid', async () => {
    const res = await postBatch([{ category: 'error', action: 'x', message: 'secret' }])

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ success: true, forwarded: false })
    expect(collector).not.toHaveBeenCalled()
  })
})
