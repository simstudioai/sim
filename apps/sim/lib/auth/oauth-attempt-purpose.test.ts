import { jsonResponse } from '@sim/testing/helpers/http'
import { betterAuth } from 'better-auth'
import { memoryAdapter } from 'better-auth/adapters/memory'
import { genericOAuth } from 'better-auth/plugins'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { oauthAttemptPurposePlugin } from '@/lib/auth/oauth-attempt-purpose'
import { configuredSsoPlugin } from '@/lib/auth/sso/plugin'

const ORIGIN = 'http://localhost:3000'
const APP = 'example-app'
const SSO_PROVIDER = 'example-sso'
const IDP = 'https://idp.example.com'
const EMAIL = 'jane@example.com'
const PASSWORD = 'correct-horse-battery-staple'

const exchangeCode = vi.fn()

/** A real Better Auth instance with the plugin mounted as `auth.ts` mounts it. */
function createAuth() {
  const database: Record<string, Array<Record<string, unknown>>> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    ssoProvider: [
      {
        id: 'sso-1',
        providerId: SSO_PROVIDER,
        issuer: IDP,
        domain: 'example.com',
        domainVerified: true,
        userId: 'admin',
        oidcConfig: JSON.stringify({
          issuer: IDP,
          clientId: 'client',
          clientSecret: 'secret',
          pkce: true,
          discoveryEndpoint: `${IDP}/.well-known/openid-configuration`,
          authorizationEndpoint: `${IDP}/authorize`,
          tokenEndpoint: `${IDP}/token`,
          userInfoEndpoint: `${IDP}/userinfo`,
          jwksEndpoint: `${IDP}/jwks`,
        }),
      },
    ],
  }
  const auth = betterAuth({
    baseURL: ORIGIN,
    secret: 'oauth-attempt-purpose-test-secret-0123456789',
    database: memoryAdapter(database),
    trustedOrigins: [IDP],
    onAPIError: { errorURL: `${ORIGIN}/oauth-error` },
    account: { accountLinking: { enabled: true, allowDifferentEmails: true } },
    emailAndPassword: { enabled: true },
    socialProviders: { google: { clientId: 'client', clientSecret: 'secret' } },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: APP,
            clientId: 'client',
            clientSecret: 'secret',
            authorizationUrl: 'https://app.example.com/authorize',
            tokenUrl: 'https://app.example.com/token',
            getToken: async () => {
              exchangeCode()
              return { accessToken: 'app-token' }
            },
            getUserInfo: async () => ({
              id: 'app-user',
              email: EMAIL,
              name: 'Jane',
              emailVerified: true,
            }),
          },
        ],
      }),
      oauthAttemptPurposePlugin(),
      configuredSsoPlugin,
    ],
  })

  const post = (path: string, body: Record<string, unknown>, cookie = '') =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify(body),
      })
    )

  async function start(path: string, body: Record<string, unknown>, session = '') {
    const response = await post(path, { callbackURL: '/workspace', ...body }, session)
    expect(response.status).toBe(200)
    const { url } = (await response.json()) as { url: string }
    return {
      state: new URL(url).searchParams.get('state') ?? '',
      cookie: [session, cookiesOf(response)].filter(Boolean).join('; '),
    }
  }

  return {
    database,
    signUp: async () =>
      cookiesOf(await post('/sign-up/email', { email: EMAIL, password: PASSWORD, name: 'Jane' })),
    startSignIn: (body: Record<string, unknown> = {}) =>
      start('/sign-in/social', { provider: 'google', ...body }),
    startSso: () => start('/sign-in/sso', { providerId: SSO_PROVIDER }),
    startConnect: (session: string, body: Record<string, unknown> = {}) =>
      start('/oauth2/link', { providerId: APP, ...body }, session),
    finish: async (path: string, attempt: { state: string; cookie: string }) => {
      const response = await auth.handler(
        new Request(`${ORIGIN}/api/auth${path}?code=code-1&state=${attempt.state}`, {
          headers: { cookie: attempt.cookie },
        })
      )
      return {
        location: response.headers.get('location'),
        startedSession: /session_token=[^;]/.test(cookiesOf(response)),
      }
    },
  }
}

function cookiesOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
}

const REFUSED = { location: `${ORIGIN}/oauth-error?error=state_mismatch`, startedSession: false }

describe('oauthAttemptPurposePlugin', () => {
  beforeEach(() => {
    exchangeCode.mockReset()
    /** An unsigned ID token: Google's callback only decodes the one its token endpoint returned. */
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const idToken = `${encode({ alg: 'RS256' })}.${encode({
      sub: 'google-user',
      email: EMAIL,
      email_verified: true,
      name: 'Jane',
    })}.signature`
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === 'https://oauth2.googleapis.com/token' || url === `${IDP}/token`) {
        exchangeCode()
        return jsonResponse({ access_token: 'token', id_token: idToken, token_type: 'Bearer' })
      }
      if (url === `${IDP}/userinfo`) {
        return jsonResponse({ sub: 'sso-user', email: EMAIL, name: 'Jane', email_verified: true })
      }
      throw new Error(`Unexpected request to ${url}`)
    })
  })

  it('finishes a social sign-in at its callback', async () => {
    const auth = createAuth()
    const result = await auth.finish('/callback/google', await auth.startSignIn())
    expect(result).toEqual({ location: '/workspace', startedSession: true })
  })

  it('finishes an SSO sign-in at its callback', async () => {
    const auth = createAuth()
    const result = await auth.finish(`/sso/callback/${SSO_PROVIDER}`, await auth.startSso())
    expect(result).toEqual({ location: '/workspace', startedSession: true })
  })

  it('connects an app for the signed-in person without starting a session', async () => {
    const auth = createAuth()
    const session = await auth.signUp()
    const result = await auth.finish(`/oauth2/callback/${APP}`, await auth.startConnect(session))

    expect(result).toEqual({ location: '/workspace', startedSession: false })
    expect(auth.database.account).toContainEqual(
      expect.objectContaining({ providerId: APP, userId: auth.database.user[0].id })
    )
  })

  it.each([
    ['as started', {}],
    ['when the request names a purpose', { additionalData: { purpose: 'connect' } }],
  ])('refuses a sign-in at a connected app’s callback %s', async (_, body) => {
    const auth = createAuth()
    const result = await auth.finish(`/oauth2/callback/${APP}`, await auth.startSignIn(body))

    expect(result).toEqual(REFUSED)
    expect(exchangeCode).not.toHaveBeenCalled()
    expect(auth.database.user).toHaveLength(0)
  })

  it('refuses a connected app at the sign-in callback', async () => {
    const auth = createAuth()
    const result = await auth.finish(`/callback/${APP}`, await auth.startSignIn())

    expect(result).toEqual(REFUSED)
    expect(exchangeCode).not.toHaveBeenCalled()
  })

  it.each(['/callback/google', `/sso/callback/${SSO_PROVIDER}`])(
    'refuses a connect attempt at the sign-in callback %s, on the page the attempt named',
    async (path) => {
      const auth = createAuth()
      const attempt = await auth.startConnect(await auth.signUp(), {
        errorCallbackURL: '/oauth/credential-connected?result=failed',
      })
      const result = await auth.finish(path, attempt)

      expect(result).toEqual({
        location: '/oauth/credential-connected?result=failed&error=state_mismatch',
        startedSession: false,
      })
      expect(exchangeCode).not.toHaveBeenCalled()
      expect(auth.database.account.map((row) => row.providerId)).toEqual(['credential'])
    }
  )

  it.each(['sign-in', 'connect'])('refuses a %s saved without a purpose', async (kind) => {
    const auth = createAuth()
    const attempt =
      kind === 'sign-in' ? await auth.startSignIn() : await auth.startConnect(await auth.signUp())
    const [record] = auth.database.verification
    const { purpose, ...earlier } = JSON.parse(String(record.value))
    expect(purpose).toBe(kind)
    record.value = JSON.stringify(earlier)

    const path = kind === 'sign-in' ? '/callback/google' : `/oauth2/callback/${APP}`
    expect(await auth.finish(path, attempt)).toEqual(REFUSED)
    expect(exchangeCode).not.toHaveBeenCalled()
  })
})
