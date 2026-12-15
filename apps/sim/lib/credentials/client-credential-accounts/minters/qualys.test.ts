import { beforeEach, describe, expect, it, vi } from 'vitest'

const { coordinated } = vi.hoisted(() => ({ coordinated: vi.fn() }))

vi.mock('@/lib/credentials/coordinated-client-token', () => ({
  resolveCoordinatedClientToken: coordinated,
}))

import { mintQualysServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/qualys'

const API_CLIENT = {
  authMethod: 'api_client',
  clientId: 'qualys-client',
  clientSecret: 'qualys-secret',
  orgId: '',
  dataCenter: 'us2',
}
const PASSWORD = {
  authMethod: 'password',
  clientId: '',
  username: 'api_user',
  clientSecret: 'user-password',
  orgId: '',
  dataCenter: 'eu1',
}

const HOUR_SECONDS = 60 * 60

/** A bare JWT like the gateway's text answer, with an optional `exp` claim. */
function jwt(exp?: number): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'RS256' })}.${part(exp === undefined ? { sub: 'u' } : { exp })}.c2ln`
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain' } })
}

const mockFetch = vi.fn<typeof fetch>()

describe('Qualys gateway token exchange', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    vi.stubGlobal('fetch', mockFetch)
    coordinated.mockReset()
    coordinated.mockImplementation(
      async (input: { exchange: () => Promise<{ accessToken: string; expiresAt: Date }> }) => {
        const exchanged = await input.exchange()
        return {
          accessToken: exchanged.accessToken,
          expiresInSeconds: Math.round((exchanged.expiresAt.getTime() - Date.now()) / 1000),
        }
      }
    )
  })

  it("sends an API client's id and secret as headers to its platform's gateway, never following a redirect", async () => {
    const requests: Request[] = []
    const token = jwt()
    mockFetch.mockImplementation(async (input, init) => {
      requests.push(new Request(input, init))
      return textResponse(`${token}\n`)
    })

    const minted = await mintQualysServiceAccountToken(API_CLIENT)

    expect(requests).toHaveLength(1)
    const [request] = requests
    expect(request.url).toBe('https://gateway.qg2.apps.qualys.com/auth/oidc')
    expect(request.method).toBe('POST')
    expect(request.redirect).toBe('error')
    expect(request.headers.get('clientId')).toBe('qualys-client')
    expect(request.headers.get('clientSecret')).toBe('qualys-secret')
    expect(minted).toMatchObject({ accessToken: token, domain: 'us2' })
    expect(JSON.stringify(minted.identity)).not.toContain('qualys-secret')
    expect(JSON.stringify(minted.identity)).not.toContain(token)
  })

  it('signs a username in with the form Patch Management requires', async () => {
    let request: Request | undefined
    mockFetch.mockImplementation(async (input, init) => {
      request = new Request(input, init)
      return textResponse(jwt())
    })

    const minted = await mintQualysServiceAccountToken(PASSWORD)

    expect(request?.url).toBe('https://gateway.qg1.apps.qualys.eu/auth')
    expect(request?.headers.get('clientSecret')).toBeNull()
    expect(Object.fromEntries(new URLSearchParams((await request?.text()) ?? ''))).toEqual({
      username: 'api_user',
      password: 'user-password',
      token: 'true',
      permissions: 'true',
    })
    expect(minted.identity?.displayName).toContain('api_user')
  })

  it('keeps an API client and a password sign-in for the same name on separate tokens', async () => {
    mockFetch.mockImplementation(async () => textResponse(jwt()))

    await mintQualysServiceAccountToken({ ...API_CLIENT, clientId: 'same', dataCenter: 'eu1' })
    await mintQualysServiceAccountToken({ ...PASSWORD, username: 'same' })

    const [clientKey, passwordKey] = coordinated.mock.calls.map(([input]) => input.application)
    expect(clientKey).not.toEqual(passwordKey)
  })

  it.each(['', 'us9', 'gateway.qg2.apps.qualys.com', 'https://evil.example'])(
    'refuses the platform %j before sending the secret anywhere',
    async (dataCenter) => {
      await expect(
        mintQualysServiceAccountToken({ ...API_CLIENT, dataCenter })
      ).rejects.toMatchObject({ code: 'invalid_credentials' })
      expect(mockFetch).not.toHaveBeenCalled()
    }
  )

  it('never keeps a token past the documented four hours', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000)
    mockFetch.mockImplementation(async () => textResponse(jwt(nowSeconds + 48 * HOUR_SECONDS)))

    const minted = await mintQualysServiceAccountToken(API_CLIENT)

    expect(minted.expiresInSeconds).toBeLessThanOrEqual(4 * HOUR_SECONDS)
    expect(minted.expiresInSeconds).toBeGreaterThan(4 * HOUR_SECONDS - 60)
  })

  it("renews sooner when the token's own expiry says so", async () => {
    const nowSeconds = Math.floor(Date.now() / 1000)
    mockFetch.mockImplementation(async () => textResponse(jwt(nowSeconds + HOUR_SECONDS)))

    const minted = await mintQualysServiceAccountToken(API_CLIENT)

    expect(minted.expiresInSeconds).toBeLessThanOrEqual(HOUR_SECONDS)
    expect(minted.expiresInSeconds).toBeGreaterThan(HOUR_SECONDS - 60)
  })

  it('falls back to four hours when the expiry claim is already past (clock skew)', async () => {
    mockFetch.mockImplementation(async () => textResponse(jwt(1)))

    const minted = await mintQualysServiceAccountToken(API_CLIENT)

    expect(minted.expiresInSeconds).toBeGreaterThan(4 * HOUR_SECONDS - 60)
  })

  it('refuses an answer that is not a token, without repeating it', async () => {
    mockFetch.mockImplementation(async () =>
      textResponse('<html><body>Login failed for qualys-secret</body></html>')
    )

    const error = await mintQualysServiceAccountToken(API_CLIENT).catch((caught) => caught)

    expect(error).toMatchObject({ code: 'provider_unavailable' })
    expect(JSON.stringify(error)).not.toContain('qualys-secret')
    expect(String(error.message)).not.toContain('Login failed')
  })

  it.each([
    [400, 'invalid_credentials'],
    [401, 'invalid_credentials'],
    [403, 'invalid_credentials'],
    [429, 'provider_unavailable'],
    [503, 'provider_unavailable'],
  ])('maps an HTTP %i token answer to %s without repeating its body', async (status, code) => {
    mockFetch.mockImplementation(async () => textResponse('Invalid credentials: api_user', status))

    const error = await mintQualysServiceAccountToken(API_CLIENT).catch((caught) => caught)

    expect(error).toMatchObject({ code })
    expect(String(error.message)).not.toContain('Invalid credentials: api_user')
  })
})
