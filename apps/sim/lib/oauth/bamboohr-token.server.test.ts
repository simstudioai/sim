import { resetEnvMock, setEnv } from '@sim/testing'
import { urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

beforeAll(() => {
  setEnv({ BAMBOOHR_CLIENT_ID: 'client-id', BAMBOOHR_CLIENT_SECRET: 'client-secret' })
})
afterAll(resetEnvMock)

import { exchangeBambooHRAuthorizationCode } from '@/lib/oauth/bamboohr-token.server'
import { refreshOAuthToken } from '@/lib/oauth/refresh.server'

const TOKENS = {
  access_token: 'access',
  refresh_token: 'refresh',
  expires_in: 3600,
  companyDomain: 'acme',
}

const mockFetch = vi.fn<typeof fetch>()

beforeEach(() => {
  mockFetch.mockReset()
  mockFetch.mockImplementation(async () => Response.json(TOKENS))
  vi.stubGlobal('fetch', mockFetch)
  urlsMockFns.mockGetBaseUrl.mockReturnValue('https://sim.test')
})
afterEach(() => {
  vi.unstubAllGlobals()
})

function sentRequest() {
  const [url, init] = mockFetch.mock.calls[0]
  return { url: String(url), body: JSON.parse(String(init?.body)), redirect: init?.redirect }
}

describe('BambooHR code exchange', () => {
  it('refuses a token issued for a company other than the one the user chose', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ ...TOKENS, companyDomain: 'other' }))
    await expect(
      exchangeBambooHRAuthorizationCode({ code: 'code', companyDomain: 'acme' })
    ).rejects.toThrow('different company')
  })

  it('refuses a token response that does not name its company', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ ...TOKENS, companyDomain: undefined }))
    await expect(
      exchangeBambooHRAuthorizationCode({ code: 'code', companyDomain: 'acme' })
    ).rejects.toThrow('different company')
  })

  it('never sends the client secret to a host other than the company account', async () => {
    await expect(
      exchangeBambooHRAuthorizationCode({ code: 'code', companyDomain: 'evil.com/' })
    ).rejects.toThrow()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('keeps the provider response out of a failed exchange error', async () => {
    mockFetch.mockResolvedValueOnce(new Response('leaked-token', { status: 400 }))
    const error = await exchangeBambooHRAuthorizationCode({
      code: 'code',
      companyDomain: 'acme',
    }).catch((caught: Error) => caught)
    expect(String(error)).toContain('HTTP 400')
    expect(String(error)).not.toContain('leaked-token')
  })
})

describe('BambooHR token refresh', () => {
  it("refreshes at the connection's own company and keeps a rotated refresh token", async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ ...TOKENS, refresh_token: 'rotated' }))
    const result = await refreshOAuthToken(
      'bamboohr',
      'stored-refresh',
      undefined,
      'bamboohr:v1:acme:connection'
    )
    expect(result).toMatchObject({ ok: true, accessToken: 'access', refreshToken: 'rotated' })
    expect(sentRequest()).toEqual({
      url: 'https://acme.bamboohr.com/token.php?request=token',
      redirect: 'error',
      body: {
        grant_type: 'refresh_token',
        refresh_token: 'stored-refresh',
        client_id: 'client-id',
        client_secret: 'client-secret',
        redirect_uri: 'https://sim.test/api/auth/oauth2/callback/bamboohr',
      },
    })
  })

  it('sends nothing when the stored account does not name a company', async () => {
    const result = await refreshOAuthToken('bamboohr', 'stored-refresh', undefined, 'evil.com')
    expect(result.ok).toBe(false)
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
