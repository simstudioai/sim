/**
 * The Sim Cloud 404 page over a real loopback website: what reaches the website, and what a
 * visitor to a missing path receives. Each test starts its own website, so its origin is a fresh
 * cache key.
 */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { envMock, resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { envFlagsMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { getMockLogger, loggerMock } from '@sim/testing/mocks/logger.mock'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/website-not-found/route'

vi.mock('@sim/logger', () => loggerMock)
vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/core/config/env', () => envMock)

const NOT_FOUND_PAGE = '<!doctype html><title>Not found</title><p>website 404</p>'
const POLICY = "default-src 'none'; script-src 'self'"
const closers: (() => Promise<void>)[] = []

interface Website {
  requests: { url: string; headers: IncomingHttpHeaders }[]
}

async function hostedWebsite(respond: (response: ServerResponse) => void): Promise<Website> {
  const requests: Website['requests'] = []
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
  setEnvFlags({ isHosted: true })
  setEnv({ LANDING_INTERNAL_ORIGIN: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  return { requests }
}

/** The website's server answers its 404 page at `/404` with status 200. */
function notFoundPage(response: ServerResponse) {
  response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': POLICY })
  response.end(NOT_FOUND_PAGE)
}

/** A missing path as Next hands it over after the fallback rewrite: the visitor's original URL. */
const visit = () =>
  GET(
    new NextRequest('https://www.sim.ai/compare?ref=x', {
      headers: { cookie: 'better-auth.session_token=secret', authorization: 'Bearer secret' },
    }),
    {}
  )

async function expectMinimalNotFound(response: Response) {
  expect(response.status).toBe(404)
  expect(response.headers.get('x-robots-tag')).toBe('noindex')
  expect(await response.text()).toContain('Page not found')
}

afterEach(() => {
  resetEnvFlagsMock()
  resetEnvMock()
})

/**
 * Every website stays up until the file ends: the document cache keys on the origin, and a port
 * freed mid-file could be handed to a later test's website, which would then read this one's copy.
 */
afterAll(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('GET /website-not-found', () => {
  it("serves the website's 404 page with status 404 and none of the visitor's data upstream", async () => {
    const website = await hostedWebsite(notFoundPage)

    const response = await visit()

    expect(response.status).toBe(404)
    expect(await response.text()).toBe(NOT_FOUND_PAGE)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('content-security-policy')).toBe(POLICY)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-robots-tag')).toBe('noindex')
    expect(website.requests.map((request) => request.url)).toEqual(['/404'])
    expect(website.requests[0].headers.cookie).toBeUndefined()
    expect(website.requests[0].headers.authorization).toBeUndefined()
  })

  it('reuses a fetched copy for later missing paths', async () => {
    const website = await hostedWebsite(notFoundPage)

    await visit()
    const response = await visit()

    expect(await response.text()).toBe(NOT_FOUND_PAGE)
    expect(website.requests).toHaveLength(1)
  })

  it('serves a minimal 404 page and a warning when the website cannot answer', async () => {
    await hostedWebsite((response) => {
      response.writeHead(500, { 'Content-Type': 'text/html' })
      response.end('<p>upstream failure</p>')
    })

    await expectMinimalNotFound(await visit())
    expect(getMockLogger('WebsiteNotFound').warn).toHaveBeenCalledWith(
      'Website 404 page unavailable',
      { reason: 'bad_status' }
    )
  })

  it('never asks a website on a self-hosted deployment', async () => {
    const website = await hostedWebsite(notFoundPage)
    setEnvFlags({ isHosted: false })

    await expectMinimalNotFound(await visit())
    expect(website.requests).toHaveLength(0)
  })
})
