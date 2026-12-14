import { resetUrlsMock, urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkRealtime } from '@/lib/self-check/infrastructure'

// The shared Vitest config restores the stubbed fetch after every test (unstubGlobals).
afterEach(() => {
  resetUrlsMock()
})

describe('checkRealtime', () => {
  it('asks a SOCKET_SERVER_URL with a trailing slash for /health, not //health', async () => {
    urlsMockFns.mockGetSocketServerUrl.mockReturnValueOnce('http://sim-realtime:3002//')
    const fetch = vi.fn(async (url: string) =>
      url === 'http://sim-realtime:3002/health'
        ? new Response('ok', { status: 200 })
        : new Response('not found', { status: 404 })
    )
    vi.stubGlobal('fetch', fetch)
    expect(await checkRealtime()).toMatchObject({ name: 'realtime', status: 'pass' })
  })
})
