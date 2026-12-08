/**
 * The root handler over a real loopback website: what reaches the website, what a visitor
 * receives at `/` for each deployment shape, and how the shared homepage cache behaves. Each
 * test starts its own website, so its origin is a fresh cache key.
 */
import { createServer, get, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { SIM_SITE_URL } from '@sim/utils/site'
import { sendResponse as sendResponseEsm } from 'next/dist/esm/server/send-response'
import { NodeNextRequest, NodeNextResponse } from 'next/dist/server/base-http/node'
import { sendResponse as sendResponseCjs } from 'next/dist/server/send-response'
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

const visit = (method = 'GET', accept?: string, acceptEncoding?: string) =>
  GET(
    new NextRequest('https://www.sim.test/', {
      method,
      headers: {
        cookie: 'better-auth.session_token=secret',
        authorization: 'Bearer secret',
        ...(accept ? { accept } : {}),
        ...(acceptEncoding ? { 'accept-encoding': acceptEncoding } : {}),
      },
    }),
    {}
  )

/**
 * Next's patched `sendResponse` in both of its builds: the bundled server may load either, so
 * each over-HTTP case runs through each.
 */
const NEXT_SEND_PATHS = [
  ['CommonJS', sendResponseCjs],
  ['ESM', sendResponseEsm],
] as const

type SendResponse = (typeof NEXT_SEND_PATHS)[number][1]

/**
 * Sends a route's response through Next's own `sendResponse`, as `next start` does, and reads
 * the raw bytes and headers a client receives.
 */
async function overHttp(
  sendResponse: SendResponse,
  response: Response
): Promise<{ headers: IncomingHttpHeaders; bytes: Buffer }> {
  const server = createServer((request, outgoing) => {
    void sendResponse(new NodeNextRequest(request), new NodeNextResponse(outgoing), response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  )
  const { port } = server.address() as AddressInfo
  return new Promise((resolve, reject) => {
    get(`http://127.0.0.1:${port}/`, (incoming) => {
      const chunks: Buffer[] = []
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
      incoming.on('end', () => resolve({ headers: incoming.headers, bytes: Buffer.concat(chunks) }))
      incoming.on('error', reject)
    }).on('error', reject)
  })
}

const DECODERS: Record<string, (bytes: Buffer) => Buffer> = {
  br: brotliDecompressSync,
  gzip: gunzipSync,
}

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
    expect(response.headers.get('vary')).toBe('Accept, Accept-Encoding, Cookie')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toBe(POLICY)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(website.requests).toHaveLength(1)
    expect(website.requests[0].headers.cookie).toBeUndefined()
    expect(website.requests[0].headers.authorization).toBeUndefined()
  })

  it.each(
    NEXT_SEND_PATHS.flatMap(([build, sendResponse]) =>
      (
        [
          ['gzip, deflate, br, zstd', 'br'],
          ['gzip', 'gzip'],
          ['gzip, identity', 'gzip'],
          ['br;q=0, gzip', 'gzip'],
          ['br;q=0.5, gzip', 'gzip'],
          ['gzip;q=0.5, identity', undefined],
          ['gzip;q=0, br;q=0', undefined],
          ['*;q=0', undefined],
          [undefined, undefined],
        ] as const
      ).map(([acceptEncoding, coding]) => [build, acceptEncoding, coding, sendResponse] as const)
    )
  )(
    'sends the page in the coding the visitor accepts, through Next (%s): %s',
    async (_build, acceptEncoding, coding, sendResponse) => {
      await hostedWebsite((response) => page(response))

      const { headers, bytes } = await overHttp(
        sendResponse,
        await visit('GET', undefined, acceptEncoding)
      )

      expect(headers['content-encoding']).toBe(coding)
      expect(headers['x-sim-encoded-body']).toBeUndefined()
      expect(headers['content-security-policy']).toBe(POLICY)
      const body = coding ? DECODERS[coding](bytes) : bytes
      expect(body.toString('utf8')).toBe(PAGE)
    }
  )

  it.each(NEXT_SEND_PATHS)(
    'sends the Markdown copy compressed, through Next (%s)',
    async (_build, sendResponse) => {
      await hostedWebsite((response, request) => website(request, response))

      const { headers, bytes } = await overHttp(
        sendResponse,
        await visit('GET', 'text/markdown', 'gzip')
      )

      expect(headers['content-encoding']).toBe('gzip')
      expect(headers['content-type']).toBe('text/markdown; charset=utf-8')
      expect(gunzipSync(bytes).toString('utf8')).toBe(MARKDOWN)
    }
  )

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

  it('serves the last good page while a minute-old copy refreshes, then the new page', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let body = '<p>first</p>'
    const website = await hostedWebsite((response) => page(response, body))

    expect(await (await visit()).text()).toBe('<p>first</p>')
    expect(await (await visit()).text()).toBe('<p>first</p>')
    expect(website.requests).toHaveLength(1)

    body = '<p>second</p>'
    vi.setSystemTime(Date.now() + 61_000)
    expect(await (await visit()).text()).toBe('<p>first</p>')
    await vi.waitFor(async () => expect(await (await visit()).text()).toBe('<p>second</p>'))
    expect(website.requests).toHaveLength(2)
  })

  it('answers at once from the last good page while the website hangs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let hang = false
    await hostedWebsite((response) => {
      if (!hang) page(response)
    })
    expect((await visit()).status).toBe(200)

    hang = true
    vi.setSystemTime(Date.now() + 61_000)
    const started = performance.now()
    const response = await visit()

    expect(response.status).toBe(200)
    expect(await response.text()).toBe(PAGE)
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('stops serving the last good page an hour after the website began failing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let down = false
    await hostedWebsite((response) => (down ? failure(response) : page(response)))
    expect((await visit()).status).toBe(200)

    down = true
    vi.setSystemTime(Date.now() + 61_000)
    expect((await visit()).status).toBe(200)

    vi.setSystemTime(Date.now() + 60 * 60_000)
    expect((await visit()).status).toBe(503)
  })

  it('waits for a fresh page, rather than refusing, once the last good page is over an hour old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let body = '<p>first</p>'
    await hostedWebsite((response) => page(response, body))
    expect(await (await visit()).text()).toBe('<p>first</p>')

    body = '<p>recovered</p>'
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000)
    const response = await visit()

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('<p>recovered</p>')
  })

  it('logs why the website was refused, both with no copy and while serving a stale one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000)
    const warn = getMockLogger('WebsiteHomepage').warn
    let policy = "default-src 'none'; script-src 'self' 'unsafe-inline'"
    await hostedWebsite((response) => {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': policy })
      response.end(PAGE)
    })

    expect((await visit()).status).toBe(503)
    expect(warn).toHaveBeenCalledWith('Website homepage unavailable', { reason: 'unsafe_policy' })

    policy = POLICY
    vi.setSystemTime(Date.now() + 61_000)
    expect((await visit()).status).toBe(200)

    policy = "script-src 'self' https:"
    vi.setSystemTime(Date.now() + 61_000)
    await visit()
    await vi.waitFor(async () => {
      await visit()
      expect(warn).toHaveBeenCalledWith('Serving a stale website homepage', {
        format: 'html',
        reason: 'unsafe_policy',
      })
    })
  })

  it.each(['text/markdown', 'text/html;q=0.5, text/markdown', 'text/plain, text/markdown;q=0.1'])(
    'serves the website Markdown copy to a client that asks for it: %s',
    async (accept) => {
      const upstream = await hostedWebsite((response, request) => website(request, response))

      const response = await visit('GET', accept)

      expect(response.status).toBe(200)
      expect(await response.text()).toBe(MARKDOWN)
      expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
      expect(response.headers.get('vary')).toBe('Accept, Accept-Encoding, Cookie')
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

  it('keeps the website noindex on both the HTML page and the Markdown copy', async () => {
    await hostedWebsite((response, request) => {
      if (request.url === '/index.md') {
        response.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'X-Robots-Tag': 'noindex',
        })
        response.end(MARKDOWN)
      } else {
        response.writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Security-Policy': POLICY,
          'X-Robots-Tag': 'noindex',
        })
        response.end(PAGE)
      }
    })

    expect((await visit()).headers.get('x-robots-tag')).toBe('noindex')
    expect((await visit('GET', 'text/markdown')).headers.get('x-robots-tag')).toBe('noindex')
  })

  it('carries an allowlisted indexing directive the website sends, normalized', async () => {
    await hostedWebsite((response) => {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': POLICY,
        'X-Robots-Tag': 'Index, Follow',
      })
      response.end(PAGE)
    })
    expect((await visit()).headers.get('x-robots-tag')).toBe('index, follow')
  })

  it('falls back to the HTML page when the website has no Markdown copy', async () => {
    await hostedWebsite((response, request) => {
      if (request.url === '/index.md') {
        response.writeHead(404, { 'Content-Type': 'text/html' })
        response.end('<p>not found</p>')
      } else page(response)
    })

    const response = await visit('GET', 'text/markdown')

    expect(response.status).toBe(200)
    expect(await response.text()).toBe(PAGE)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('content-security-policy')).toBe(POLICY)
    expect(response.headers.get('vary')).toBe('Accept, Accept-Encoding, Cookie')
  })

  it('offers sign-in when neither the Markdown copy nor the HTML page can be fetched', async () => {
    await hostedWebsite((response) => failure(response))

    const response = await visit('GET', 'text/markdown')

    expect(response.status).toBe(503)
    expect(response.headers.get('vary')).toBe('Accept, Accept-Encoding, Cookie')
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
