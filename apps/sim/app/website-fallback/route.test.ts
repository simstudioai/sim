/**
 * The website fallback over a real loopback website: what reaches the website for a missing Sim
 * Cloud path, and what the visitor receives for each answer the website can give. Each test starts
 * its own website, so the unreachable-website hold of one never covers another.
 */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET, POST } from '@/app/website-fallback/route'

const NOT_FOUND_PAGE = '<!doctype html><title>Not found</title><p>website 404</p>'
const POLICY = "default-src 'none'; script-src 'self'"
const closers: (() => Promise<void>)[] = []

interface Website {
  origin: string
  requests: { method: string; url: string; headers: IncomingHttpHeaders }[]
}

async function hostedWebsite(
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
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  setEnvFlags({ isHosted: true })
  setEnv({ LANDING_INTERNAL_ORIGIN: origin })
  return { origin, requests }
}

function notFound(response: ServerResponse) {
  response.writeHead(404, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': POLICY,
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'Set-Cookie': 'site=1',
  })
  response.end(NOT_FOUND_PAGE)
}

function redirect(location: string) {
  return (response: ServerResponse) => {
    response.writeHead(301, { Location: location })
    response.end()
  }
}

/** A missing path as Next hands it over after the fallback rewrite: the visitor's original URL. */
const visit = (path: string, handler = GET) =>
  handler(
    new NextRequest(`https://www.sim.ai${path}`, {
      method: handler === GET ? 'GET' : 'POST',
      headers: { cookie: 'better-auth.session_token=secret', authorization: 'Bearer secret' },
    }),
    {}
  )

async function expectPlatformNotFound(response: Response) {
  expect(response.status).toBe(404)
  expect(response.headers.get('x-robots-tag')).toBe('noindex')
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.text()).toContain('Page not found')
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

describe('GET /website-fallback', () => {
  it("serves the website's 404 for the visitor's path and query, and none of the visitor's data upstream", async () => {
    const website = await hostedWebsite(notFound)

    const response = await visit('/compare/caf%C3%A9%2Fx?ref=a%20b&utm=1')

    expect(response.status).toBe(404)
    expect(await response.text()).toBe(NOT_FOUND_PAGE)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
    expect(response.headers.get('content-security-policy')).toBe(POLICY)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(website.requests).toHaveLength(1)
    expect(website.requests[0].method).toBe('GET')
    expect(website.requests[0].url).toMatch(/^\/compare\/caf%C3%A9%2Fx\?ref=a(%20|\+)b&utm=1$/)
    expect(website.requests[0].headers.cookie).toBeUndefined()
    expect(website.requests[0].headers.authorization).toBeUndefined()
  })

  it.each([
    ['a path on its private origin', (origin: string) => `${origin}/compare/sim`, '/compare/sim'],
    ['the canonical website', () => 'https://www.sim.ai/blog?page=2', '/blog?page=2'],
    ['a relative path', () => 'pricing#plans', '/compare/pricing#plans'],
    [
      'a path that reads as another host',
      (origin: string) => `${origin}//evil.test/x`,
      '/evil.test/x',
    ],
    ['another site', () => 'https://docs.sim.ai/introduction', 'https://docs.sim.ai/introduction'],
  ])(
    'passes a website redirect to %s on as the visitor should follow it',
    async (_case, target, expected) => {
      let origin = ''
      const website = await hostedWebsite((response) => redirect(target(origin))(response))
      origin = website.origin

      const response = await visit('/compare/old')

      expect(response.status).toBe(301)
      expect(response.headers.get('location')).toBe(expected)
    }
  )

  it('refuses a website redirect to a non-web scheme', async () => {
    await hostedWebsite(redirect('javascript:alert(1)'))

    await expectPlatformNotFound(await visit('/compare/old'))
  })

  it.each(['/website-fallback', '/website-fallback/compare'])(
    'answers a direct request for %s as a missing page without asking the website',
    async (path) => {
      const website = await hostedWebsite(notFound)

      await expectPlatformNotFound(await visit(path))
      expect(website.requests).toHaveLength(0)
    }
  )

  it('never asks a website on a self-hosted deployment', async () => {
    const website = await hostedWebsite(notFound)
    setEnvFlags({ isHosted: false })

    await expectPlatformNotFound(await visit('/compare'))
    expect(website.requests).toHaveLength(0)
  })

  it('answers with its own 404 page and a warning when the website fails', async () => {
    // Warnings are throttled per minute; earlier failures in this file must not hold this one back.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
    await hostedWebsite((response) => {
      response.writeHead(500, { 'Content-Type': 'text/html' })
      response.end('<p>upstream failure</p>')
    })

    await expectPlatformNotFound(await visit('/compare'))
    expect(getMockLogger('WebsiteFallback').warn).toHaveBeenCalledWith('Website page unavailable', {
      reason: 'bad_status',
    })
  })

  it('stops asking an unreachable website for ten seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T00:00:00Z'))
    const website = await hostedWebsite((response) => response.socket?.destroy())

    await expectPlatformNotFound(await visit('/one'))
    await expectPlatformNotFound(await visit('/two'))
    expect(website.requests).toHaveLength(1)

    vi.setSystemTime(new Date('2026-12-09T00:00:10Z'))
    await expectPlatformNotFound(await visit('/three'))
    expect(website.requests).toHaveLength(2)
  })

  it('does not pass an overlong path on', async () => {
    const website = await hostedWebsite(notFound)

    await expectPlatformNotFound(await visit(`/${'a'.repeat(2_100)}`))
    expect(website.requests).toHaveLength(0)
  })

  it('answers any method but a read as a missing page without asking the website', async () => {
    const website = await hostedWebsite(notFound)

    await expectPlatformNotFound(await visit('/compare', POST))
    expect(website.requests).toHaveLength(0)
  })
})
