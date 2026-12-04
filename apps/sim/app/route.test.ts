/**
 * The root handler over a real loopback website: what reaches the website, what a visitor
 * receives at `/` for each deployment shape, and how the shared homepage cache behaves. Each
 * test starts its own website, so its origin is a fresh cache key.
 */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { SIM_SITE_URL } from '@sim/utils/site'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/route'

const PAGE = '<!doctype html><title>Sim</title>'
const POLICY = "default-src 'none'; script-src 'self'"
const FALLBACK_POLICY =
  "default-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
const closers: (() => Promise<void>)[] = []

interface Website {
  origin: string
  requests: { method: string; url: string; headers: IncomingHttpHeaders }[]
}

async function startWebsite(
  respond: (response: ServerResponse, request: { url?: string }) => void
): Promise<Website> {
  const requests: Website['requests'] = []
  const server = createServer((request, response) => {
    requests.push({
      method: request.method ?? '',
      url: request.url ?? '',
      headers: request.headers,
    })
    respond(response, request)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  )
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests }
}

function page(response: ServerResponse, body = PAGE) {
  response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': POLICY })
  response.end(body)
}

function failure(response: ServerResponse) {
  response.writeHead(500, { 'Content-Type': 'text/html' })
  response.end('<p>upstream failure</p>')
}

async function hostedWebsite(
  respond: (response: ServerResponse, request: { url?: string }) => void
): Promise<Website> {
  const website = await startWebsite(respond)
  setEnvFlags({ isHosted: true })
  setEnv({ LANDING_INTERNAL_ORIGIN: website.origin })
  return website
}

const MARKDOWN = '# Sim\n\nAgents for the work that runs itself.\n'

/** The website: its HTML page at `/`, its Markdown copy at `/index.md`. */
function website(request: { url?: string }, response: ServerResponse) {
  if (request.url === '/index.md') {
    response.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' })
    response.end(MARKDOWN)
  } else page(response)
}

const visit = (method = 'GET', accept?: string) =>
  GET(
    new NextRequest('https://www.sim.test/', {
      method,
      headers: {
        cookie: 'better-auth.session_token=secret',
        authorization: 'Bearer secret',
        ...(accept ? { accept } : {}),
      },
    }),
    {}
  )

beforeAll(() => {
  // The unit setup stubs `fetch`; these tests use the real one against loopback servers.
  vi.unstubAllGlobals()
})

afterEach(async () => {
  vi.useRealTimers()
  resetEnvFlagsMock()
  resetEnvMock()
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('GET /', () => {
  it('serves the website homepage with its policy and none of the visitor data upstream', async () => {
    const website = await hostedWebsite((response) => {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': POLICY,
        'Cache-Control': 'public, max-age=31536000',
        'Access-Control-Allow-Origin': '*',
      })
      response.end(PAGE)
    })

    const response = await visit()

    expect(response.status).toBe(200)
    expect(await response.text()).toBe(PAGE)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('vary')).toBe('Accept, Cookie')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toBe(POLICY)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(website.requests).toHaveLength(1)
    expect(website.requests[0].headers.cookie).toBeUndefined()
    expect(website.requests[0].headers.authorization).toBeUndefined()
  })

  it('answers HEAD from the website page without a HEAD upstream', async () => {
    const website = await hostedWebsite((response) => page(response))

    const response = await visit('HEAD')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toBe(POLICY)
    expect(website.requests.map((request) => request.method)).toEqual(['GET'])
  })

  it('offers sign-in, not the website response, when the website misbehaves', async () => {
    await hostedWebsite((response) => {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': POLICY,
        'Set-Cookie': 'planted=1',
      })
      response.end('<p>planted page</p>')
    })

    const response = await visit()

    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('content-security-policy')).toBe(FALLBACK_POLICY)
    expect(response.headers.get('retry-after')).toBe('60')
    expect(response.headers.get('set-cookie')).toBeNull()
    const body = await response.text()
    expect(body).not.toContain('planted')
    expect(body).toContain('href="/login"')
  })

  it('fetches once for many concurrent visitors', async () => {
    const website = await hostedWebsite((response) => {
      setTimeout(() => page(response), 50)
    })

    const responses = await Promise.all(Array.from({ length: 8 }, () => visit()))

    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(200))
    expect(website.requests).toHaveLength(1)
  })

  it('refetches after a minute and serves the last good page while the website fails, for up to an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let mode: 'first' | 'second' | 'down' = 'first'
    const website = await hostedWebsite((response) => {
      if (mode === 'down') failure(response)
      else page(response, mode === 'first' ? '<p>first</p>' : '<p>second</p>')
    })

    expect(await (await visit()).text()).toBe('<p>first</p>')
    expect(await (await visit()).text()).toBe('<p>first</p>')
    expect(website.requests).toHaveLength(1)

    mode = 'second'
    vi.setSystemTime(Date.now() + 61_000)
    expect(await (await visit()).text()).toBe('<p>second</p>')
    expect(website.requests).toHaveLength(2)

    mode = 'down'
    vi.setSystemTime(Date.now() + 61_000)
    const stale = await visit()
    expect(stale.status).toBe(200)
    expect(await stale.text()).toBe('<p>second</p>')

    vi.setSystemTime(Date.now() + 60 * 60_000)
    expect((await visit()).status).toBe(503)
  })

  it.each(['text/markdown', 'text/html;q=0.5, text/markdown', 'text/plain, text/markdown;q=0.1'])(
    'serves the website Markdown copy to a client that asks for it: %s',
    async (accept) => {
      const upstream = await hostedWebsite((response, request) => website(request, response))

      const response = await visit('GET', accept)

      expect(response.status).toBe(200)
      expect(await response.text()).toBe(MARKDOWN)
      expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
      expect(response.headers.get('vary')).toBe('Accept, Cookie')
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('link')).toBe(`<${SIM_SITE_URL}/>; rel="canonical"`)
      expect(upstream.requests.map((request) => request.url)).toEqual(['/index.md'])
    }
  )

  it('caches the HTML page and the Markdown copy separately', async () => {
    const upstream = await hostedWebsite((response, request) => website(request, response))

    expect(await (await visit()).text()).toBe(PAGE)
    expect(await (await visit('GET', 'text/markdown')).text()).toBe(MARKDOWN)
    expect(await (await visit()).text()).toBe(PAGE)
    expect(upstream.requests.map((request) => request.url)).toEqual(['/', '/index.md'])
  })

  it('serves HTML to a client that declines Markdown with q=0', async () => {
    const upstream = await hostedWebsite((response, request) => website(request, response))

    const response = await visit('GET', 'text/html, text/markdown;q=0')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(upstream.requests.map((request) => request.url)).toEqual(['/'])
  })

  it('offers sign-in when the website answers the Markdown copy with another type', async () => {
    await hostedWebsite((response) => page(response))

    const response = await visit('GET', 'text/markdown')

    expect(response.status).toBe(503)
    expect(response.headers.get('vary')).toBe('Accept, Cookie')
  })

  it('sends visitors to sign-in while the website origin is unset or empty (landing disabled)', async () => {
    setEnvFlags({ isHosted: true })
    for (const origin of [undefined, '']) {
      setEnv({ LANDING_INTERNAL_ORIGIN: origin })
      const response = await visit()
      expect(response.status).toBe(307)
      expect(response.headers.get('location')).toBe('/login')
    }
  })

  it('sends self-hosted visitors to sign-in without contacting a configured website', async () => {
    const website = await startWebsite((response) => page(response))
    setEnvFlags({ isHosted: false })
    setEnv({ LANDING_INTERNAL_ORIGIN: website.origin })

    const response = await visit()

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('/login')
    expect(website.requests).toHaveLength(0)
  })
})
