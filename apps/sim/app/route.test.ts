/**
 * The root handler over a real loopback website: what an anonymous visitor receives at `/` for
 * each deployment shape, and that nothing from the website's response but its page and policy
 * reaches them.
 */
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/route'

const PAGE = '<!doctype html><title>Sim</title>'
const closers: (() => Promise<void>)[] = []

async function startWebsite(respond: (response: ServerResponse) => void): Promise<string> {
  const server = createServer((_request, response) => respond(response))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  )
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const visit = () =>
  GET(
    new NextRequest('https://www.sim.test/', {
      headers: { cookie: 'unrelated=1', authorization: 'Bearer secret' },
    }),
    {}
  )

beforeAll(() => {
  vi.unstubAllGlobals()
})

afterEach(async () => {
  resetEnvFlagsMock()
  resetEnvMock()
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('GET /', () => {
  it('serves the website homepage uncached, with only its page policy carried over', async () => {
    setEnvFlags({ isHosted: true })
    setEnv({
      LANDING_INTERNAL_ORIGIN: await startWebsite((response) => {
        response.writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Security-Policy': "default-src 'none'",
          'Cache-Control': 'public, max-age=31536000',
          'Access-Control-Allow-Origin': '*',
        })
        response.end(PAGE)
      }),
    })

    const response = await visit()

    expect(response.status).toBe(200)
    expect(await response.text()).toBe(PAGE)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('content-security-policy')).toBe("default-src 'none'")
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  it('offers sign-in, not the website response, when the website misbehaves', async () => {
    setEnvFlags({ isHosted: true })
    setEnv({
      LANDING_INTERNAL_ORIGIN: await startWebsite((response) => {
        response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'planted=1' })
        response.end('<p>planted page</p>')
      }),
    })

    const response = await visit()

    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('set-cookie')).toBeNull()
    const body = await response.text()
    expect(body).not.toContain('planted')
    expect(body).toContain('href="/login"')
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
    let contacted = false
    setEnvFlags({ isHosted: false })
    setEnv({
      LANDING_INTERNAL_ORIGIN: await startWebsite((response) => {
        contacted = true
        response.writeHead(200, { 'Content-Type': 'text/html' })
        response.end(PAGE)
      }),
    })

    const response = await visit()

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('/login')
    expect(contacted).toBe(false)
  })
})
