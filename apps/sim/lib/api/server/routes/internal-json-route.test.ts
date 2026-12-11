import { getRequestContext } from '@sim/logger'
import { rateLimiterMock, rateLimiterMockFns } from '@sim/testing/mocks/rate-limiter.mock'
import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)
const mockEnforceUserRateLimit = rateLimiterMockFns.mockEnforceUserRateLimit

import { requestJsonRevalidated } from '@/lib/api/client/request'
import { defineRouteContract } from '@/lib/api/contracts'
import { completeProjectFileUploadContract } from '@/lib/api/contracts/project-file-uploads'
import { adminErrorPolicy } from '@/lib/api/server/admin/route'
import {
  defineInternalJsonRoute,
  InternalUnauthenticatedError,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
} from '@/lib/api/server/routes/internal-json-route'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import { EGRESS_UNAVAILABLE_MESSAGE, OrchestrationError } from '@/lib/core/orchestration/types'
import { HttpError } from '@/lib/core/utils/http-error'

const mockGetRequestContext = vi.mocked(getRequestContext)

class TestLockedError extends HttpError {
  readonly statusCode = 423
}

class TestUnavailableError extends HttpError {
  readonly statusCode = 503
}

const operation = { id: 'test.read', capability: 'none' } as const
const auth = {
  authenticate: vi.fn(async () => ({
    kind: 'session' as const,
    userId: 'user-1',
    sessionId: 'session-1',
  })),
}

const contract = defineRouteContract({
  method: 'GET',
  path: '/api/test/internal-json-route',
  response: {
    mode: 'json',
    schema: z.object({ value: z.string() }),
  },
})

describe('defineInternalJsonRoute', () => {
  beforeEach(() => {
    mockGetRequestContext.mockReturnValue(undefined)
  })

  it('applies a user-scoped admission limit after authentication and before execution', async () => {
    const execute = vi.fn(async () => ({ value: 'unreachable' }))
    mockEnforceUserRateLimit.mockResolvedValueOnce(
      NextResponse.json(
        { error: 'Rate limit exceeded', retryAfter: 60_000 },
        { status: 429, headers: { 'Retry-After': '60' } }
      )
    )
    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.user({ bucketName: 'test.read' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: () => undefined,
      useCase: { operation, execute },
    })

    const response = await handler(new NextRequest('http://localhost/api/test/internal-json-route'))

    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('60')
    await expect(response.json()).resolves.toEqual({
      error: 'Rate limit exceeded',
      retryAfter: 60_000,
    })
    expect(mockEnforceUserRateLimit).toHaveBeenCalledWith('test.read', 'user-1', undefined)
    expect(execute).not.toHaveBeenCalled()
  })

  it('answers an HttpError in the Admin envelope under the Admin error policy', async () => {
    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: adminErrorPolicy('Failed to read'),
      mapInput: () => undefined,
      useCase: {
        operation,
        async execute(): Promise<{ value: string }> {
          throw new TestUnavailableError('Service temporarily unavailable')
        },
      },
    })

    const response = await handler(new NextRequest('http://localhost/api/test/internal-json-route'))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'UNAVAILABLE', message: 'Service temporarily unavailable' },
    })
  })

  it('preserves HttpError status through the internal envelope', async () => {
    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: () => undefined,
      useCase: {
        operation,
        async execute(): Promise<{ value: string }> {
          throw new TestLockedError('Table imports are locked')
        },
      },
    })

    const response = await handler(new NextRequest('http://localhost/api/test/internal-json-route'))

    expect(response.status).toBe(423)
    await expect(response.json()).resolves.toEqual({
      error: 'Table imports are locked',
      requestId: expect.any(String),
    })
    expect(response.headers.get('x-request-id')).toBeTruthy()
  })

  it('projects a classified orchestration error as a bare error envelope', async () => {
    mockGetRequestContext.mockReturnValue({ requestId: 'req-orchestration' })

    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: () => undefined,
      useCase: {
        operation,
        async execute() {
          throw new OrchestrationError('not_found', 'Widget not found')
        },
      },
    })

    const response = await handler(new NextRequest('http://localhost/api/test/internal-json-route'))
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body).toEqual({ error: 'Widget not found', requestId: 'req-orchestration' })
    expect(body).not.toHaveProperty('success')
  })

  it('applies static response headers to success and every failure stage', async () => {
    const staticHeaderContract = defineRouteContract({
      method: 'POST',
      path: '/api/test/internal-json-route',
      body: z.object({ outcome: z.enum(['success', 'failure']) }),
      response: { mode: 'json', schema: z.object({ value: z.string() }) },
    })
    const handler = defineInternalJsonRoute({
      contract: staticHeaderContract,
      auth: {
        async authenticate(request) {
          if (request.headers.get('x-reject-auth') === 'true') {
            throw new InternalUnauthenticatedError('Unauthorized')
          }
          return { kind: 'session' as const, userId: 'user-1', sessionId: 'session-1' }
        },
      },
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: ({ body }) => body.outcome,
      useCase: {
        operation,
        async execute({ input }: { input: 'success' | 'failure' }): Promise<{ value: string }> {
          if (input === 'failure') throw new Error('Unhandled')
          return { value: 'ok' }
        },
      },
      staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
    })

    const cases: Array<[NextRequest, number]> = [
      [
        new NextRequest('http://localhost/api/test/internal-json-route', {
          method: 'POST',
          body: JSON.stringify({ outcome: 'success' }),
        }),
        200,
      ],
      [
        new NextRequest('http://localhost/api/test/internal-json-route', {
          method: 'POST',
          headers: { 'x-reject-auth': 'true' },
        }),
        401,
      ],
      [
        new NextRequest('http://localhost/api/test/internal-json-route', {
          method: 'POST',
          body: '{',
        }),
        400,
      ],
      [
        new NextRequest('http://localhost/api/test/internal-json-route', {
          method: 'POST',
          body: JSON.stringify({ outcome: 'failure' }),
        }),
        500,
      ],
    ]

    for (const [request, expectedStatus] of cases) {
      const response = await handler(request)
      expect(response.status).toBe(expectedStatus)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    }
  })

  it('orders auth, rate limiting, parsing, async mapping, and application execution', async () => {
    const events: string[] = []
    const orderedContract = defineRouteContract({
      method: 'POST',
      path: '/api/test/internal-json-route',
      body: z.object({ value: z.string() }).transform((body) => {
        events.push('parse')
        return body
      }),
      response: { mode: 'json', schema: z.object({ value: z.string() }) },
    })
    const handler = defineInternalJsonRoute({
      contract: orderedContract,
      auth: {
        async authenticate() {
          events.push('auth')
          return { kind: 'session' as const, userId: 'user-1', sessionId: 'session-1' }
        },
      },
      operation,
      rateLimit: {
        kind: 'none',
        reason: 'Unit test',
        async enforce() {
          events.push('rate')
        },
      },
      errorPolicy: internalOrchestrationErrorPolicy,
      async mapInput({ body }) {
        events.push('map:start')
        await Promise.resolve()
        events.push('map:end')
        return body.value
      },
      useCase: {
        operation,
        async execute({ input }: { input: string }): Promise<{ value: string }> {
          events.push('use-case')
          return { value: input }
        },
      },
    })

    const response = await handler(
      new NextRequest('http://localhost/api/test/internal-json-route', {
        method: 'POST',
        body: JSON.stringify({ value: 'ok' }),
      })
    )

    expect(response.status).toBe(200)
    expect(events).toEqual(['auth', 'rate', 'parse', 'map:start', 'map:end', 'use-case'])
  })

  it('validates the contract response before invoking the finalizer', async () => {
    const finalizeResponse = vi.fn()
    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: () => undefined,
      useCase: {
        operation,
        async execute() {
          return { value: 42 }
        },
      },
      present: ({ value }) => ({ value: value as unknown as string }),
      finalizeResponse,
    })

    const response = await handler(new NextRequest('http://localhost/api/test/internal-json-route'))

    expect(response.status).toBe(500)
    expect(finalizeResponse).not.toHaveBeenCalled()
  })

  it('keeps every cookie a finalizer clears on its own header line', async () => {
    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: () => undefined,
      useCase: {
        operation,
        async execute() {
          return { value: 'ok' }
        },
      },
      finalizeResponse: () => ({
        headers: new Headers([
          ['set-cookie', 'session_token=; Max-Age=0; Path=/'],
          ['set-cookie', 'session_data=; Max-Age=0; Path=/'],
        ]),
      }),
    })

    const response = await handler(new NextRequest('http://localhost/api/test/internal-json-route'))

    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie()).toEqual([
      'session_token=; Max-Age=0; Path=/',
      'session_data=; Max-Age=0; Path=/',
    ])
  })

  it('fails closed when the application selects an undeclared success status', async () => {
    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: () => undefined,
      useCase: {
        operation,
        async execute() {
          return { value: 'ok' }
        },
      },
      statusForResult: () => 201,
    })

    const response = await handler(new NextRequest('http://localhost/api/test/internal-json-route'))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ error: 'Internal server error' })
  })
})

describe('revalidation by ETag', () => {
  beforeEach(() => {
    mockGetRequestContext.mockReturnValue(undefined)
  })

  it('answers an unchanged result 304 with no body, and a changed one 200 with its new tag', async () => {
    let value = 'first'
    const execute = vi.fn(async () => ({ value }))
    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: () => undefined,
      useCase: { operation, execute },
      entityTag: (result) => `v-${result.value}`,
    })
    const served: Response[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const response = await handler(
        new NextRequest(new Request(new URL(url, 'http://localhost'), init))
      )
      served.push(response.clone())
      return response
    })

    const first = await requestJsonRevalidated(contract, {})
    expect(first).toEqual({ notModified: false, body: { value: 'first' }, etag: '"v-first"' })

    const unchanged = await requestJsonRevalidated(contract, {}, first.etag)
    expect(unchanged).toEqual({ notModified: true, etag: '"v-first"' })
    expect(served[1].status).toBe(304)
    expect(await served[1].text()).toBe('')

    value = 'second'
    const changed = await requestJsonRevalidated(contract, {}, first.etag)
    expect(changed).toEqual({ notModified: false, body: { value: 'second' }, etag: '"v-second"' })
    // The use case runs on every read, so authorization is never skipped by a matching tag.
    expect(execute).toHaveBeenCalledTimes(3)
    vi.unstubAllGlobals()
  })
})

describe('HEAD on a route whose GET is not safe', () => {
  function headRequest() {
    return new NextRequest('http://localhost/api/test/internal-json-route', { method: 'HEAD' })
  }

  function defineUnsafeRead(authorize: () => Promise<void>) {
    const execute = vi.fn(async () => ({ value: 'read' }))
    const handler = defineInternalJsonRoute({
      contract,
      auth,
      operation,
      headSafe: false,
      rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      mapInput: () => undefined,
      useCase: { operation, execute, authorize },
    })
    return { handler, execute }
  }

  it('authorizes and answers bodiless without running the read', async () => {
    const authorize = vi.fn(async () => {})
    const { handler, execute } = defineUnsafeRead(authorize)

    const response = await handler(headRequest())

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('')
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(execute).not.toHaveBeenCalled()
  })

  it('answers the status the GET would have when authorization refuses', async () => {
    const { handler, execute } = defineUnsafeRead(async () => {
      throw new OrchestrationError('not_found', 'Widget not found')
    })

    const response = await handler(headRequest())

    expect(response.status).toBe(404)
    expect(execute).not.toHaveBeenCalled()
  })

  it('refuses at definition a use case with no authorize', () => {
    expect(() =>
      defineInternalJsonRoute({
        contract,
        auth,
        operation,
        headSafe: false,
        rateLimit: internalRateLimits.none({ reason: 'Unit test' }),
        errorPolicy: internalOrchestrationErrorPolicy,
        mapInput: () => undefined,
        useCase: { operation, execute: async () => ({ value: 'read' }) },
      })
    ).toThrow(/headSafe: false/)
  })
})

describe('internal error projection', () => {
  class TestDomainError extends Error {}
  const domainPolicy = {
    project: (error: unknown) =>
      error instanceof TestDomainError
        ? internalErrorResponse(400, { error: error.message })
        : null,
  }
  const routeThrowing = (error: Error) =>
    defineInternalJsonRoute({
      contract,
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Error projection regression' }),
      errorPolicy: domainPolicy,
      mapInput: () => undefined,
      useCase: {
        operation,
        async execute(): Promise<{ value: string }> {
          throw error
        },
      },
    })

  it('answers an egress outage wrapped in a domain error with 503, not the policy status', async () => {
    const outage = new TestDomainError('Could not reach the provider', {
      cause: new OutboundRoutingError('GATEWAY_UNAVAILABLE'),
    })
    const response = await routeThrowing(outage)(
      new NextRequest('http://localhost/api/test/internal-json-route')
    )

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ error: EGRESS_UNAVAILABLE_MESSAGE })
  })

  it("keeps the policy's status for a domain error that is not an outage", async () => {
    const response = await routeThrowing(new TestDomainError('Bad input'))(
      new NextRequest('http://localhost/api/test/internal-json-route')
    )

    expect(response.status).toBe(400)
  })
})

describe('optional upload completion JSON', () => {
  it.each([undefined, '{}'])('accepts an empty completion body: %s', async (body) => {
    const handler = defineInternalJsonRoute({
      contract: defineRouteContract({
        method: 'POST',
        path: '/api/test/complete',
        body: completeProjectFileUploadContract.body,
        response: { mode: 'json', schema: z.object({ completed: z.boolean() }) },
      }),
      auth,
      operation,
      rateLimit: internalRateLimits.none({ reason: 'Parser regression' }),
      errorPolicy: internalOrchestrationErrorPolicy,
      parseOptions: { optionalJsonBody: true },
      mapInput: () => undefined,
      useCase: { operation, execute: async () => ({ completed: true }) },
    })
    const response = await handler(
      new NextRequest('http://localhost/api/test/complete', { method: 'POST', body })
    )
    expect(response.status).toBe(200)
  })
})
