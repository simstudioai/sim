import { jsonResponse } from '@sim/testing/helpers/http'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkMicrosoft } from '@/lib/self-check/microsoft'

const TENANT = '11111111-2222-3333-4444-555555555555'

function configure(overrides: Record<string, string | undefined> = {}) {
  setEnv({
    MICROSOFT_CLIENT_ID: 'client-id',
    MICROSOFT_CLIENT_SECRET: 'client-secret',
    MICROSOFT_CLOUD: 'usgov',
    MICROSOFT_TENANT_ID: TENANT,
    ...overrides,
  })
}

function entraError(status: number, aadsts: number) {
  return jsonResponse({ error: 'invalid_client', error_codes: [aadsts] }, status)
}

// The shared Vitest config restores the stubbed fetch after every test (unstubGlobals).
afterEach(resetEnvMock)

describe('checkMicrosoft', () => {
  it('signs in at the configured tenant and cloud, then reaches that cloud’s Graph', async () => {
    configure()
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      url === `https://login.microsoftonline.us/${TENANT}/oauth2/v2.0/token`
        ? jsonResponse({ access_token: 'token' })
        : new Response('', { status: 401 })
    )
    vi.stubGlobal('fetch', fetch)

    expect(await checkMicrosoft()).toMatchObject({ name: 'microsoft', status: 'pass' })
    const body = fetch.mock.calls[0][1]?.body as URLSearchParams
    expect(body.get('grant_type')).toBe('client_credentials')
    expect(body.get('scope')).toBe('https://graph.microsoft.us/.default')
    expect(fetch.mock.calls[1][0]).toBe('https://graph.microsoft.us/v1.0/')
  })

  it('names the setting to fix when Entra refuses the secret', async () => {
    configure()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => entraError(401, 7000215))
    )
    const result = await checkMicrosoft()
    expect(result.status).toBe('fail')
    expect(result.detail).toContain('MICROSOFT_CLIENT_SECRET')
    expect(result.detail).toContain('AADSTS7000215')
  })

  it('warns, still checking Graph, when Conditional Access blocks app-only sign-in', async () => {
    configure()
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      url.includes('/oauth2/v2.0/token')
        ? entraError(400, 53003)
        : new Response('', { status: 401 })
    )
    vi.stubGlobal('fetch', fetch)
    expect((await checkMicrosoft()).status).toBe('warn')
    expect(fetch).toHaveBeenCalledWith('https://graph.microsoft.us/v1.0/', expect.anything())
  })

  it('sends the secret exactly as configured, as member connections do', async () => {
    configure({ MICROSOFT_CLIENT_SECRET: 'client-secret\n' })
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => entraError(401, 7000215))
    vi.stubGlobal('fetch', fetch)

    expect((await checkMicrosoft()).status).toBe('fail')
    const body = fetch.mock.calls[0][1]?.body as URLSearchParams
    expect(body.get('client_secret')).toBe('client-secret\n')
  })

  it('warns, without failing, when the app has no service principal in the tenant yet', async () => {
    configure()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, _init?: RequestInit) =>
        url.includes('/oauth2/v2.0/token')
          ? entraError(400, 7000229)
          : new Response('', { status: 401 })
      )
    )
    expect(await checkMicrosoft()).toMatchObject({ status: 'warn' })
  })

  it('reports an unreachable Graph without naming its host', async () => {
    configure()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, _init?: RequestInit) => {
        if (url.includes('/oauth2/v2.0/token')) {
          return jsonResponse({ access_token: 'token' })
        }
        throw new TypeError('fetch failed')
      })
    )
    const result = await checkMicrosoft()
    expect(result.status).toBe('fail')
    expect(result.detail).toContain('Graph')
    expect(result.detail).not.toMatch(/microsoft\.us|https?:/)
  })

  it('checks only reachability for a multi-tenant app, which has no tenant to sign in to', async () => {
    configure({ MICROSOFT_CLOUD: undefined, MICROSOFT_TENANT_ID: undefined })
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 })
    )
    vi.stubGlobal('fetch', fetch)

    expect((await checkMicrosoft()).status).toBe('pass')
    const urls = fetch.mock.calls.map(([url]) => url)
    expect(urls).toEqual([
      'https://login.microsoftonline.com/organizations/v2.0/.well-known/openid-configuration',
      'https://graph.microsoft.com/v1.0/',
    ])
  })

  it('fails on a mistyped cloud without calling Microsoft', async () => {
    configure({ MICROSOFT_CLOUD: 'gcc-high' })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    const result = await checkMicrosoft()
    expect(result.status).toBe('fail')
    expect(result.detail).toContain('MICROSOFT_CLOUD must be one of')
    expect(result.detail).not.toContain('gcc-high')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('skips a deployment with no Microsoft app', async () => {
    configure({ MICROSOFT_CLIENT_ID: undefined, MICROSOFT_CLIENT_SECRET: undefined })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    expect((await checkMicrosoft()).status).toBe('skip')
    expect(fetch).not.toHaveBeenCalled()
  })
})
