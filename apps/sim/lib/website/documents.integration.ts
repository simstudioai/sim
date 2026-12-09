/**
 * The website document fetch against a real loopback HTTP server: nothing between the helper
 * and the socket is mocked, so each refusal is the one a misbehaving website would trigger.
 */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import {
  type DocumentFetchLimits,
  fetchWebsiteDocument,
  getWebsiteDocument,
} from '@/lib/website/documents'

const PAGE = '<!doctype html><title>Sim</title><h1>Agents for the work that runs itself</h1>'
const LIMITS: DocumentFetchLimits = { timeoutMs: 300, maxBytes: 64 * 1024 }
const POLICY = "default-src 'none'; script-src 'self'"

interface Upstream {
  origin: string
  requests: { url: string; headers: IncomingHttpHeaders }[]
}

const closers: (() => Promise<void>)[] = []

async function startUpstream(respond: (response: ServerResponse) => void): Promise<Upstream> {
  const requests: Upstream['requests'] = []
  const server = createServer((request, response) => {
    requests.push({ url: request.url ?? '', headers: request.headers })
    respond(response)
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

function html(response: ServerResponse, headers: Record<string, string> = {}) {
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': POLICY,
    ...headers,
  })
  response.end(PAGE)
}

afterEach(() => {
  vi.useRealTimers()
})

/**
 * Every website stays up until the file ends: the document cache keys on the origin, and a port
 * freed mid-file could be handed to a later test's website, which would then read this one's copy.
 */
afterAll(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('fetchWebsiteDocument', () => {
  it('returns the page and the website policy, requesting only the root', async () => {
    const upstream = await startUpstream((response) => html(response))

    const result = await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)

    expect(result).toEqual({ ok: true, body: PAGE, contentSecurityPolicy: POLICY, robotsTag: null })
    expect(upstream.requests).toHaveLength(1)
    expect(upstream.requests[0].url).toBe('/')
  })

  it('accepts a policy whose default-src restricts script when script-src is absent', async () => {
    const policy = "default-src 'self'; style-src 'self'"
    const upstream = await startUpstream((response) =>
      html(response, { 'Content-Security-Policy': policy })
    )
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toMatchObject({
      ok: true,
      contentSecurityPolicy: policy,
    })
  })

  it('accepts the website production policy', async () => {
    // Verbatim from simstudioai/site deploy/nginx.conf (default policy, fix/landing-parity-audit).
    const policy =
      "default-src 'none'; script-src 'self' https://www.googletagmanager.com https://www.google-analytics.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://analytics.ahrefs.com https://static.ads-twitter.com; style-src 'self'; img-src 'self' data: https://www.google.com https://*.google-analytics.com https://www.googletagmanager.com https://*.g.doubleclick.net https://www.googleadservices.com https://t.co https://analytics.twitter.com; media-src 'self'; font-src 'self'; connect-src 'self' https://sim-sim.inth.app https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com https://analytics.google.com https://www.google.com https://analytics.ahrefs.com https://*.g.doubleclick.net https://www.googleadservices.com https://analytics.twitter.com; frame-src https://td.doubleclick.net https://www.googleadservices.com; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
    const upstream = await startUpstream((response) =>
      html(response, { 'Content-Security-Policy': policy })
    )
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toMatchObject({
      ok: true,
      contentSecurityPolicy: policy,
    })
  })

  it.each([
    ['noindex', 'noindex'],
    ['noindex, nofollow', 'noindex, nofollow'],
    ['NoIndex,max-snippet:-1', 'noindex, max-snippet:-1'],
    ['noindex, unavailable_after: 2027-01-01', 'noindex'],
    ['googlebot: noindex', 'noindex'],
    ['googlebot: none', 'noindex'],
    ['index, unavailable_after: 2027-01-01', null],
    ['max-image-preview:none, unavailable_after: 2027-01-01', null],
    ['noindex\nSet-Cookie: x=1', null],
  ])(
    'passes on the website indexing directives when all are known, and a noindex in any case: %j',
    async (tag, expected) => {
      const upstream = await startUpstream((response) => {
        response.writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Security-Policy': POLICY,
          'X-Robots-Tag': tag.replace('\n', ' '),
        })
        response.end(PAGE)
      })
      expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toMatchObject({
        ok: true,
        robotsTag: expected,
      })
    }
  )

  it('refuses a page without its own page policy', async () => {
    const upstream = await startUpstream((response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end(PAGE)
    })
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'no_policy',
    })
  })

  it.each([
    "default-src 'none'; script-src 'self' 'unsafe-inline'",
    "default-src 'none'; script-src 'self' 'unsafe-eval'",
    "default-src 'none'; script-src *",
    "default-src 'none'; script-src 'self' data:",
    "default-src 'none'; script-src 'self' http:",
    "default-src 'self' 'unsafe-inline'; style-src 'self'",
    "style-src 'self'; img-src 'self'",
    "default-src 'none'; script-src 'self' https:",
    "default-src 'none'; script-src 'self' blob:",
    "default-src 'none'; script-src 'self' filesystem:",
    "default-src 'none'; script-src 'self' https://*.example.com",
    "default-src 'none'; script-src 'self'; script-src-elem 'self' 'unsafe-inline'",
    "default-src 'none'; script-src 'self'; script-src-attr 'unsafe-inline'",
    "default-src 'none'; script-src 'self'; script-src-elem https:",
  ])('refuses a page policy that lets script run unsafely: %s', async (policy) => {
    const upstream = await startUpstream((response) =>
      html(response, { 'Content-Security-Policy': policy })
    )
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'unsafe_policy',
    })
  })

  it.each([
    "default-src 'none'; script-src 'self'; frame-ancestors *",
    "default-src 'none'; script-src 'self'; frame-ancestors https://example.com",
    "default-src 'none'; script-src 'self'; frame-ancestors 'self' https:",
  ])('refuses a page policy that lets other sites frame the page: %s', async (policy) => {
    const upstream = await startUpstream((response) =>
      html(response, { 'Content-Security-Policy': policy })
    )
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'unsafe_policy',
    })
  })

  it('accepts a page policy that lets only this origin frame the page', async () => {
    const policy = "default-src 'none'; script-src 'self'; frame-ancestors 'self'"
    const upstream = await startUpstream((response) =>
      html(response, { 'Content-Security-Policy': policy })
    )
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toMatchObject({
      ok: true,
      contentSecurityPolicy: policy,
    })
  })

  it('refuses a response with more than one page policy', async () => {
    const upstream = await startUpstream((response) => {
      response.setHeader('Content-Type', 'text/html')
      response.setHeader('Content-Security-Policy', [POLICY, "script-src 'unsafe-inline'"])
      response.end(PAGE)
    })
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'multiple_policies',
    })
  })

  it('refuses an empty page', async () => {
    const upstream = await startUpstream((response) => {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': POLICY })
      response.end()
    })
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'empty',
    })
  })

  it('refuses a website that is slow to answer', async () => {
    const upstream = await startUpstream(() => {})
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'timeout',
    })
  })

  it('refuses a body that stalls after the headers', async () => {
    const upstream = await startUpstream((response) => {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': POLICY })
      response.write('<!doctype html><title>Sim</title>')
    })
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'timeout',
    })
  })

  it('refuses an oversized page whether or not it declares its length', async () => {
    const body = 'x'.repeat(LIMITS.maxBytes + 1)
    const declared = await startUpstream((response) => {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': POLICY,
        'Content-Length': body.length,
      })
      response.end(body)
    })
    const chunked = await startUpstream((response) => {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': POLICY })
      response.write(body.slice(0, LIMITS.maxBytes))
      response.end(body.slice(LIMITS.maxBytes))
    })
    for (const upstream of [declared, chunked]) {
      expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
        ok: false,
        reason: 'too_large',
      })
    }
  })

  it('refuses a response that is not HTML', async () => {
    const upstream = await startUpstream((response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end('{"html":false}')
    })
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'wrong_type',
    })
  })

  it('refuses a redirect without following it', async () => {
    const upstream = await startUpstream((response) => {
      response.writeHead(302, { Location: '/elsewhere' })
      response.end()
    })
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'redirect',
    })
    expect(upstream.requests.map((request) => request.url)).toEqual(['/'])
  })

  it('refuses a page that sets a cookie', async () => {
    const upstream = await startUpstream((response) =>
      html(response, { 'Set-Cookie': 'session=planted; Path=/' })
    )
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'sets_cookie',
    })
  })

  it('refuses an error status', async () => {
    const upstream = await startUpstream((response) => {
      response.writeHead(500, { 'Content-Type': 'text/html' })
      response.end('<p>upstream failure</p>')
    })
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'bad_status',
    })
  })

  it('refuses an origin with a path, query, credentials or another scheme, without a request', async () => {
    const upstream = await startUpstream((response) => html(response))
    const { host } = new URL(upstream.origin)
    for (const origin of [
      `${upstream.origin}/landing`,
      `${upstream.origin}/?preview=1`,
      `http://user:secret@${host}`,
      `ftp://${host}`,
      'not a url',
    ]) {
      expect(await fetchWebsiteDocument(origin, 'home', LIMITS)).toEqual({
        ok: false,
        reason: 'invalid_origin',
      })
    }
    expect(upstream.requests).toHaveLength(0)
  })

  it('reports an origin nothing listens on as unreachable', async () => {
    const upstream = await startUpstream((response) => html(response))
    await closers.pop()?.()
    expect(await fetchWebsiteDocument(upstream.origin, 'home', LIMITS)).toEqual({
      ok: false,
      reason: 'unreachable',
    })
  })
})

describe('getWebsiteDocument', () => {
  it('answers from a recent failure, without asking the website again, while it has no copy', async () => {
    const upstream = await startUpstream((response) => {
      response.writeHead(500, { 'Content-Type': 'text/html' })
      response.end('<p>upstream failure</p>')
    })
    const failure = { ok: false, reason: 'bad_status' }
    expect(await getWebsiteDocument(upstream.origin, 'home')).toEqual(failure)
    expect(await getWebsiteDocument(upstream.origin, 'home')).toEqual(failure)
    expect(upstream.requests).toHaveLength(1)

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 11_000)
    expect(await getWebsiteDocument(upstream.origin, 'home')).toEqual(failure)
    expect(upstream.requests).toHaveLength(2)
  })
})
