import { createMockRequest, resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const handlerMocks = vi.hoisted(() => ({
  betterAuthGET: vi.fn(),
  betterAuthPOST: vi.fn(),
  credentialGroupCallback: vi.fn(),
  credentialGroupRateLimit: vi.fn(),
  ensureAnonymousUserExists: vi.fn(),
  createAnonymousSession: vi.fn(() => ({
    user: { id: 'anon' },
    session: { id: 'anon-session' },
  })),
}))

vi.mock('better-auth/next-js', () => ({
  toNextJsHandler: () => ({
    GET: handlerMocks.betterAuthGET,
    POST: handlerMocks.betterAuthPOST,
  }),
}))

vi.mock('@/lib/auth/anonymous', () => ({
  ensureAnonymousUserExists: handlerMocks.ensureAnonymousUserExists,
  createAnonymousSession: handlerMocks.createAnonymousSession,
}))

vi.mock('@/lib/credential-groups/oauth-state', () => ({
  isCredentialGroupOAuthState: (state: string) => state.startsWith('cg_'),
}))

vi.mock('@/lib/credential-groups/providers', () => ({
  CREDENTIAL_GROUP_PROVIDER_IDS: ['gmail', 'google-calendar', 'confluence', 'jira', 'slack'],
  CREDENTIAL_GROUP_STANDARD_OAUTH_PROVIDER_IDS: ['gmail', 'google-calendar', 'confluence', 'jira'],
  getCredentialGroupStandardOAuthProviderFromProviderId: (providerId: string) => {
    const providers: Record<string, string> = {
      'google-email': 'gmail',
      'google-calendar': 'google-calendar',
      confluence: 'confluence',
      jira: 'jira',
    }
    const provider = providers[providerId]
    if (!provider) throw new Error(`Unsupported managed OAuth provider: ${providerId}`)
    return provider
  },
}))

vi.mock('@/lib/credential-groups/rate-limit', () => ({
  enforcePublicCredentialGroupIpRateLimit: handlerMocks.credentialGroupRateLimit,
}))

vi.mock('@/app/api/credential-groups/oauth-callback', () => ({
  handleCredentialGroupOAuthCallback: handlerMocks.credentialGroupCallback,
}))

import { GET, POST } from '@/app/api/auth/[...all]/route'

afterAll(resetEnvFlagsMock)
beforeEach(() => setEnvFlags({ isAuthDisabled: false }))

describe('auth catch-all route managed OAuth callbacks', () => {
  beforeEach(() => {
    handlerMocks.credentialGroupRateLimit.mockResolvedValue(null)
    handlerMocks.credentialGroupCallback.mockResolvedValue(new Response(null, { status: 204 }))
  })

  it.each([
    ['google-email', 'gmail'],
    ['google-calendar', 'google-calendar'],
    ['confluence', 'confluence'],
    ['jira', 'jira'],
  ])('dispatches a managed %s callback by its state prefix', async (providerId, provider) => {
    const request = createMockRequest(
      'GET',
      undefined,
      {},
      `http://localhost:3000/api/auth/oauth2/callback/${providerId}?state=cg_attempt&code=code-1`
    )

    const response = await GET(request)

    expect(response.status).toBe(204)
    expect(handlerMocks.credentialGroupRateLimit).toHaveBeenCalledWith(request, 'oauth-callback')
    expect(handlerMocks.credentialGroupCallback).toHaveBeenCalledWith({
      request,
      provider,
      query: { state: 'cg_attempt', code: 'code-1' },
      limited: null,
    })
    expect(handlerMocks.betterAuthGET).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'preserves connector callbacks with authentication disabled=%s',
    async (authDisabled) => {
      setEnvFlags({ isAuthDisabled: authDisabled })
      handlerMocks.betterAuthGET.mockResolvedValueOnce(new Response(null, { status: 204 }))
      const request = createMockRequest(
        'GET',
        undefined,
        {},
        'http://localhost:3000/api/auth/oauth2/callback/jira?state=better-auth-state&code=code-1'
      )

      const response = await GET(request)

      expect(response.status).toBe(204)
      expect(handlerMocks.betterAuthGET).toHaveBeenCalledWith(request)
      expect(handlerMocks.credentialGroupCallback).not.toHaveBeenCalled()
    }
  )

  it('rejects a managed state sent to an unsupported connector callback', async () => {
    const request = createMockRequest(
      'GET',
      undefined,
      {},
      'http://localhost:3000/api/auth/oauth2/callback/unknown?state=cg_attempt&code=code-1'
    )

    const response = await GET(request)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Unsupported managed OAuth provider.',
    })
    expect(handlerMocks.betterAuthGET).not.toHaveBeenCalled()
    expect(handlerMocks.credentialGroupCallback).not.toHaveBeenCalled()
  })
})

describe('auth catch-all route (DISABLE_AUTH get-session)', () => {
  beforeEach(() => {
    setEnvFlags({ isAuthDisabled: false })
  })

  it('returns anonymous session in better-auth response envelope when auth is disabled', async () => {
    setEnvFlags({ isAuthDisabled: true })

    const req = createMockRequest(
      'GET',
      undefined,
      {},
      'http://localhost:3000/api/auth/get-session'
    )

    const res = await GET(req)
    const json = await res.json()

    expect(handlerMocks.ensureAnonymousUserExists).toHaveBeenCalledTimes(1)
    expect(handlerMocks.betterAuthGET).not.toHaveBeenCalled()
    expect(json).toEqual({
      user: { id: 'anon' },
      session: { id: 'anon-session' },
    })
  })
})

describe('auth catch-all route endpoints Sim does not serve', () => {
  it.each([
    ['GET', 'account-info'],
    ['GET', 'list-sessions'],
    ['GET', 'organization/list-user-invitations'],
    ['GET', '.well-known/openid-configuration'],
    ['GET', 'oauth2/end-session'],
    ['GET', 'oauth2/userinfo'],
    ['POST', 'oauth2/userinfo'],
    ['POST', 'request-password-reset'],
    ['POST', 'email-otp/request-password-reset'],
    ['POST', 'forget-password/email-otp'],
    /**
     * The email OTP plugin's other endpoints that send or check codes, which
     * `verificationCodeLimitsPlugin` does not limit.
     */
    ['POST', 'email-otp/check-verification-otp'],
    ['POST', 'email-otp/reset-password'],
    ['POST', 'email-otp/change-email'],
    ['POST', 'email-otp/request-email-change'],
    ['POST', 'sign-in/email-otp'],
    ['POST', 'organization/create'],
    ['POST', 'organization/accept-invitation'],
    ['POST', 'sso/update-provider'],
    ['POST', 'sso/delete-provider'],
    ['POST', 'sso/request-domain-verification'],
    ['POST', 'sso/verify-domain'],
    ['POST', 'oauth2/create-client'],
    ['POST', 'oauth2/update-client'],
    ['POST', 'oauth2/delete-client'],
    ['POST', 'oauth2/update-consent'],
    ['POST', 'oauth2/client/rotate-secret'],
    ['POST', 'oauth2/register'],
    ['POST', 'oauth2/introspect'],
    ['POST', 'oauth2/token'],
    ['POST', 'oauth2/revoke'],
    ['GET', 'an-endpoint-a-future-version-adds'],
    ['POST', 'an-endpoint-a-future-version-adds'],
    ['POST', 'admin/set-user-password'],
    /** Served for the other method only. */
    ['GET', 'sign-out'],
    /** An exact entry covers neither its children nor its siblings. */
    ['GET', 'get-session/extra'],
    ['POST', 'callbacks/google'],
  ] as const)('refuses %s /%s without reaching Better Auth', async (method, path) => {
    const req = createMockRequest(
      method,
      method === 'POST' ? {} : undefined,
      {},
      `http://localhost:3000/api/auth/${path}`
    )

    const res = await (method === 'GET' ? GET : POST)(req)

    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(handlerMocks.betterAuthGET).not.toHaveBeenCalled()
    expect(handlerMocks.betterAuthPOST).not.toHaveBeenCalled()
  })
})

describe('auth catch-all route verification sender', () => {
  it.each(['forget-password', 'sign-in', 'change-email'])(
    'refuses the verification sender asked for %s',
    async (type) => {
      const req = createMockRequest(
        'POST',
        { email: 'victim@example.com', type },
        {},
        'http://localhost:3000/api/auth/email-otp/send-verification-otp'
      )

      expect((await POST(req)).status).toBe(404)
      expect(handlerMocks.betterAuthPOST).not.toHaveBeenCalled()
    }
  )

  it('refuses the verification sender when the body cannot be read', async () => {
    const req = createMockRequest(
      'POST',
      undefined,
      {},
      'http://localhost:3000/api/auth/email-otp/send-verification-otp'
    )

    expect((await POST(req)).status).toBe(404)
    expect(handlerMocks.betterAuthPOST).not.toHaveBeenCalled()
  })
})

describe('OAuth provider client endpoints', () => {
  beforeEach(() => {
    handlerMocks.betterAuthPOST.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    )
  })

  it.each([true, false])(
    'preserves authenticated connector linking with authentication disabled=%s',
    async (authDisabled) => {
      setEnvFlags({ isAuthDisabled: authDisabled })
      const request = createMockRequest(
        'POST',
        { providerId: 'google-email', callbackURL: 'http://localhost:3000/workspace' },
        { cookie: 'better-auth.session_token=existing-session' },
        'http://localhost:3000/api/auth/oauth2/link'
      )

      const response = await POST(request)

      expect(response.status).toBe(200)
      expect(handlerMocks.betterAuthPOST).toHaveBeenCalledExactlyOnceWith(request)
    }
  )
})
