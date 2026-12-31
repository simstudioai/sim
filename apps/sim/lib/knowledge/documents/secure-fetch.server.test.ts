import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { fetch as realFetch } from 'undici/index.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  route: vi.fn(),
  gatewayFetch: vi.fn(),
  directFetch: vi.fn(),
}))
vi.mock('@/lib/core/network/context.server', () => ({
  resolveCurrentOutboundRoute: mocks.route,
}))
vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { OutboundRoutingError } from '@/lib/core/network/routing'
import { PayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { fetchWithRetry, secureFetchWithRetry } from '@/lib/knowledge/documents/secure-fetch.server'
import { readBodyWithLimit } from '@/connectors/utils'

inputValidationMockFns.mockCreateSsrfGuardedFetchWithDispatcher.mockImplementation(() => ({
  fetch: mocks.gatewayFetch,
}))

const url = 'https://api.example.invalid/items'
const noRetries = { maxRetries: 0, retryBudgetMs: 1_000 }

beforeEach(() => {
  vi.stubGlobal('fetch', mocks.directFetch)
  inputValidationMockFns.mockSecureFetchWithValidation.mockReset()
  mocks.route.mockResolvedValue({ kind: 'direct' })
  mocks.directFetch.mockImplementation(async () => new Response('direct'))
  mocks.gatewayFetch.mockImplementation(async () => new Response('gateway'))
})

describe('connector request routing', () => {
  it('reads policy after provider admission and never bypasses a revoked route', async () => {
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init: RequestInit, transport: typeof fetch) => {
        mocks.route.mockRejectedValue(new OutboundRoutingError('ROUTE_BLOCKED'))
        return transport(input, init)
      }
    )
    await expect(fetchWithRetry(url, {}, { ...noRetries, fetcher })).rejects.toMatchObject({
      code: 'ROUTE_BLOCKED',
    })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.directFetch).not.toHaveBeenCalled()
    expect(mocks.gatewayFetch).not.toHaveBeenCalled()
  })

  it('does not fall back to native fetch after gateway failure', async () => {
    mocks.route.mockResolvedValue({ kind: 'gateway' })
    mocks.gatewayFetch.mockRejectedValue(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))
    await expect(fetchWithRetry(url, {}, noRetries)).rejects.toMatchObject({
      code: 'GATEWAY_UNAVAILABLE',
    })
    expect(mocks.directFetch).not.toHaveBeenCalled()
  })
})

describe('a connection dropped while the body is read', () => {
  const retries = { maxRetries: 2, initialDelayMs: 1, retryBudgetMs: 10_000 }
  const servers: http.Server[] = []

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections()
      server.close()
    }
  })

  /** Serves `body`, cutting the socket halfway through the first `drops` responses. */
  async function startServer(body: Buffer, drops: number) {
    let requests = 0
    const server = http.createServer((_req, res) => {
      requests++
      res.writeHead(200, { 'content-type': 'application/json', 'x-attempt': String(requests) })
      if (requests <= drops) {
        res.write(body.subarray(0, body.length / 2), () => res.destroy())
      } else {
        res.end(body)
      }
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return {
      origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      requests: () => requests,
    }
  }

  it('is retried like one dropped while sending the request', async () => {
    mocks.directFetch.mockImplementation(realFetch)
    const server = await startServer(Buffer.from(JSON.stringify({ pages: [1, 2, 3] })), 1)

    const response = await fetchWithRetry(server.origin, {}, retries)

    expect(await response.json()).toEqual({ pages: [1, 2, 3] })
    expect(response.headers.get('x-attempt')).toBe('2')
    expect(response.url).toBe(`${server.origin}/`)
    expect(server.requests()).toBe(2)
  })

  it('fails once its retries are spent', async () => {
    mocks.directFetch.mockImplementation(realFetch)
    const server = await startServer(Buffer.from(JSON.stringify({ pages: [1, 2, 3] })), 10)

    await expect(fetchWithRetry(server.origin, {}, retries)).rejects.toMatchObject({
      cause: { code: 'UND_ERR_SOCKET' },
    })
    expect(server.requests()).toBe(3)
  })

  it('hands over a body too large to hold without losing or reordering bytes', async () => {
    mocks.directFetch.mockImplementation(realFetch)
    const body = Buffer.alloc(20 * 1024 * 1024)
    for (let offset = 0; offset < body.length; offset += 4) body.writeUInt32LE(offset, offset)
    const server = await startServer(body, 0)

    const response = await fetchWithRetry(server.origin, {}, retries)

    expect(Buffer.from(await response.arrayBuffer()).equals(body)).toBe(true)
  })

  it('does not pull a large body into memory before the caller reads it', async () => {
    const chunk = new Uint8Array(1024 * 1024)
    let pulled = 0
    const cancelled = vi.fn()
    mocks.directFetch.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled++
            controller.enqueue(chunk)
          },
          cancel: cancelled,
        })
      )
    )

    const response = await fetchWithRetry(url, {}, retries)
    expect(pulled).toBeLessThan(16)
    await response.body?.cancel()
    expect(cancelled).toHaveBeenCalledOnce()
  })

  function secureResponse(body: ReadableStream<Uint8Array>) {
    const response = new Response(body)
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: response.headers,
      body: response.body,
      text: () => response.text(),
      json: () => response.json(),
      arrayBuffer: () => response.arrayBuffer(),
    }
  }

  it('leaves a body over the size cap for the caller to skip, without retrying it', async () => {
    const tooLarge = new PayloadSizeLimitError({ label: 'response body', maxBytes: 4 })
    inputValidationMockFns.mockSecureFetchWithValidation.mockResolvedValue(
      secureResponse(new ReadableStream({ pull: (controller) => controller.error(tooLarge) }))
    )

    const response = await secureFetchWithRetry(url, { profile: 'configuredEndpoint' }, retries)

    expect(await readBodyWithLimit(response, 1024)).toBeNull()
    expect(inputValidationMockFns.mockSecureFetchWithValidation).toHaveBeenCalledOnce()
  })

  it('is retried for a user-controlled host too', async () => {
    const dropped = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })
    inputValidationMockFns.mockSecureFetchWithValidation
      .mockResolvedValueOnce(
        secureResponse(new ReadableStream({ pull: (controller) => controller.error(dropped) }))
      )
      .mockResolvedValueOnce(secureResponse(new Blob(['{"projects":[7]}']).stream()))

    const response = await secureFetchWithRetry(url, { profile: 'configuredEndpoint' }, retries)

    expect(await response.json()).toEqual({ projects: [7] })
    expect(await response.text()).toBe('{"projects":[7]}')
  })

  it('closes a request whose body stalls until the retry budget runs out', async () => {
    let requestSignal: AbortSignal | undefined
    inputValidationMockFns.mockSecureFetchWithValidation.mockImplementation(
      async (_url: string, options: { signal?: AbortSignal }) => {
        requestSignal = options.signal
        return secureResponse(new ReadableStream())
      }
    )

    await expect(
      secureFetchWithRetry(
        url,
        { profile: 'configuredEndpoint' },
        { ...retries, retryBudgetMs: 50 }
      )
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(requestSignal?.aborted).toBe(true)
  })

  it('follows the caller’s own rule for what to retry', async () => {
    const busy = new Error('provider is busy')
    inputValidationMockFns.mockSecureFetchWithValidation
      .mockResolvedValueOnce(
        secureResponse(new ReadableStream({ pull: (controller) => controller.error(busy) }))
      )
      .mockResolvedValueOnce(secureResponse(new Blob(['done']).stream()))

    const response = await secureFetchWithRetry(
      url,
      { profile: 'configuredEndpoint' },
      { ...retries, retryCondition: (error) => error === busy }
    )

    expect(await response.text()).toBe('done')
  })

  it('stops retrying when the request is cancelled, though the retries have a signal too', async () => {
    const request = new AbortController()
    const dropped = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })
    inputValidationMockFns.mockSecureFetchWithValidation.mockImplementation(async () => {
      request.abort()
      throw dropped
    })

    await expect(
      secureFetchWithRetry(
        url,
        { profile: 'configuredEndpoint', signal: request.signal },
        { ...retries, signal: new AbortController().signal }
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(inputValidationMockFns.mockSecureFetchWithValidation).toHaveBeenCalledOnce()
  })
})
