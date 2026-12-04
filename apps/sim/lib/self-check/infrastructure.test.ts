import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { resetUrlsMock, urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkRealtime, checkRedis } from '@/lib/self-check/infrastructure'

afterEach(() => {
  resetEnvMock()
  resetUrlsMock()
})

describe('checkRedis', () => {
  it('fails when REDIS_URL is unset, since the app requires Redis', async () => {
    setEnv({ REDIS_URL: undefined })
    expect(await checkRedis()).toMatchObject({ name: 'redis', status: 'fail' })
  })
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
