import { sha256Hex } from '@sim/security/hash'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  apiServerRoutesMock,
  apiServerRoutesMockFns,
} from '@sim/testing/mocks/api-server-routes.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialGroupOAuthError } from '@/lib/credential-groups/provider-adapter'
import { OAuthIdentityVerificationError } from '@/lib/oauth/identity-error'

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  completeOAuth: vi.fn(),
  consumeAttempt: vi.fn(),
  completeSetupOAuth: vi.fn(),
}))

vi.mock('@/lib/knowledge/application/github-setup', () => ({
  completeGitHubSetupReaderOAuth: { execute: mocks.completeSetupOAuth },
}))
vi.mock('@/lib/api/server/routes', () => apiServerRoutesMock)
vi.mock('@/lib/credential-groups/application/enrollment-auth', () => ({
  credentialGroupOAuthAttemptPrincipal: mocks.authenticate,
}))
vi.mock('@/lib/credential-groups/application/public-enrollment', () => ({
  completePublicCredentialGroupOAuth: { execute: mocks.completeOAuth },
}))
vi.mock('@/lib/credential-groups/oauth-state', () => ({
  consumeCredentialGroupOAuthAttempt: mocks.consumeAttempt,
}))

import { handleCredentialGroupOAuthCallback } from '@/app/api/credential-groups/oauth-callback'

const { mockInternalSessionAuthenticate } = apiServerRoutesMockFns

const { error: logError } = getMockLogger('CredentialGroupOAuthCallbackAPI')

urlsMockFns.mockGetBaseUrl.mockReturnValue('https://sim.test')

const completionId = '550e8400-e29b-41d4-a716-446655440000'
const attempt = {
  provider: 'github-repositories',
  invitationToken: 'invitation-token',
  optionId: 'option-1',
  returnTo: 'search',
} as const

function completeCallback() {
  return handleCredentialGroupOAuthCallback({
    request: createMockRequest({
      url: 'https://sim.test/api/auth/oauth2/callback/github-repositories?state=cg_state&code=code-1',
    }),
    provider: 'github-repositories',
    query: { state: 'cg_state', code: 'code-1' },
    limited: null,
  })
}

describe('GitHub managed OAuth failure presentation', () => {
  beforeEach(() => {
    mocks.authenticate.mockResolvedValue({ kind: 'credential_group_enrollment' })
  })

  describe.each([false, true])('completion redirect: %s', (completionRedirect) => {
    it.each([
      {
        failure: new OAuthIdentityVerificationError('email_unverified', 'emails'),
        status: 'github_email_unverified',
      },
      {
        failure: new OAuthIdentityVerificationError('email_access_denied', 'emails', 403),
        status: 'github_email_access_denied',
      },
      {
        failure: new OAuthIdentityVerificationError('provider_unavailable', 'profile', 503),
        status: 'provider_unavailable',
      },
      {
        failure: new OAuthIdentityVerificationError('rate_limited', 'emails', 403),
        status: 'rate_limited',
      },
      {
        failure: new OAuthIdentityVerificationError('invalid_response', 'emails'),
        status: 'provider_unavailable',
      },
      {
        failure: new OAuthIdentityVerificationError('provider_rejected', 'profile', 401),
        status: 'failed',
      },
    ])('presents $status and logs only safe diagnostics', async ({ failure, status }) => {
      mocks.consumeAttempt.mockResolvedValue({ ...attempt, completionRedirect, completionId })
      mocks.completeOAuth.mockRejectedValueOnce(
        new CredentialGroupOAuthError('Private details: member@example.com ghu_token', 502, failure)
      )
      const response = await completeCallback()
      const location = new URL(response.headers.get('location')!, 'https://sim.test')
      expect(location.searchParams.get('oauth')).toBe(status)
      if (completionRedirect) {
        expect(location.pathname).toBe('/credential-groups/complete')
        expect(location.searchParams.get('completionId')).toBe(completionId)
      } else {
        expect(location.pathname).toBe('/credential-groups/enroll/invitation-token')
        expect(location.searchParams.get('optionId')).toBe(attempt.optionId)
        expect(location.searchParams.get('returnTo')).toBe('search')
      }
      expect(logError).toHaveBeenCalledExactlyOnceWith('Managed OAuth authorization failed', {
        provider: 'github-repositories',
        failure: status,
        errorClass: 'credential_group_oauth',
        statusCode: 502,
        identityReason: failure.reason,
        identityStage: failure.stage,
        providerStatus: failure.httpStatus,
      })
      expect(response.headers.get('location')).not.toContain('member@example.com')
      expect(response.headers.get('location')).not.toContain('ghu_token')
    })
  })

  it('does not infer an identity failure from an untyped provider exception', async () => {
    mocks.consumeAttempt.mockResolvedValue(attempt)
    mocks.completeOAuth.mockRejectedValueOnce(new Error('member@example.com ghu_token'))
    const response = await completeCallback()
    expect(response.headers.get('location')).toContain('oauth=failed')
    expect(logError).toHaveBeenCalledExactlyOnceWith('Managed OAuth authorization failed', {
      provider: 'github-repositories',
      failure: 'failed',
      errorClass: 'unexpected',
      stage: 'enrollment_completion',
      errorType: 'Error',
      fingerprint: sha256Hex('member@example.com ghu_token').slice(0, 12),
    })
  })

  it('identifies a wrapped database failure without logging SQL, parameters, or provider data', async () => {
    const cause = Object.assign(new Error('duplicate key for member@example.com'), {
      name: 'PostgresError',
      code: '23505',
      detail: 'ghu_private_token',
    })
    mocks.consumeAttempt.mockResolvedValue(attempt)
    mocks.completeOAuth.mockRejectedValueOnce(
      new Error('Failed query: INSERT INTO credential\nparams: ghu_private_token', { cause })
    )
    const response = await completeCallback()
    expect(response.headers.get('location')).toContain('oauth=failed')
    expect(logError).toHaveBeenCalledExactlyOnceWith('Managed OAuth authorization failed', {
      provider: 'github-repositories',
      failure: 'failed',
      errorClass: 'unexpected',
      stage: 'enrollment_completion',
      errorType: 'PostgresError',
      databaseCode: '23505',
      fingerprint: sha256Hex(cause.message).slice(0, 12),
    })
    const logged = JSON.stringify(logError.mock.calls)
    expect(logged).not.toContain('member@example.com')
    expect(logged).not.toContain('ghu_private_token')
    expect(logged).not.toContain('INSERT')
  })
})

describe('GitHub installation setup OAuth return target', () => {
  beforeEach(() => {
    mockInternalSessionAuthenticate.mockResolvedValue(
      createSessionPrincipal({ userId: 'admin', sessionId: 'browser' })
    )
  })

  it.each(['session_authentication', 'setup_completion'])(
    'identifies an unexpected failure during %s without exposing its message',
    async (stage) => {
      mocks.consumeAttempt.mockResolvedValue({
        ...attempt,
        returnTo: 'github-installation',
        organizationId: 'organization',
        completionId,
      })
      const error = new TypeError('private callback data')
      if (stage === 'session_authentication') {
        mockInternalSessionAuthenticate.mockRejectedValueOnce(error)
      } else {
        mocks.completeSetupOAuth.mockRejectedValueOnce(error)
      }
      const response = await completeCallback()
      expect(response.headers.get('location')).toContain('oauth=failed')
      expect(logError).toHaveBeenCalledExactlyOnceWith('Managed OAuth authorization failed', {
        provider: 'github-repositories',
        failure: 'failed',
        errorClass: 'unexpected',
        stage,
        errorType: 'TypeError',
        fingerprint: sha256Hex(error.message).slice(0, 12),
      })
    }
  )
  it('resumes only the server-owned setup after the guarded OAuth completion', async () => {
    mocks.consumeAttempt.mockResolvedValue({
      ...attempt,
      returnTo: 'github-installation',
      organizationId: 'organization',
      completionId,
      completionRedirect: true,
    })
    mocks.completeSetupOAuth.mockResolvedValue({ credentialId: 'reader' })
    const response = await completeCallback()
    const url = new URL(response.headers.get('location')!, 'https://sim.test')
    expect(url.pathname).toBe('/api/knowledge/github/setup/continue')
    expect(url.searchParams.get('organizationId')).toBe('organization')
    expect(url.searchParams.get('setupId')).toBe(completionId)
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(mocks.completeSetupOAuth).toHaveBeenCalled()
    expect(mocks.completeOAuth).not.toHaveBeenCalled()
  })
  it('returns classified OAuth failure to setup status without accepting a client redirect URL', async () => {
    mocks.consumeAttempt.mockResolvedValue({
      ...attempt,
      returnTo: 'github-installation',
      organizationId: 'organization',
      completionId,
      completionRedirect: true,
    })
    const response = await handleCredentialGroupOAuthCallback({
      request: createMockRequest({
        url: 'https://sim.test/api/auth/oauth2/callback/github-repositories',
      }),
      provider: 'github-repositories',
      query: { state: 'cg_state', error: 'access_denied' },
      limited: null,
    })
    const url = new URL(response.headers.get('location')!, 'https://sim.test')
    expect(url.origin).toBe('https://sim.test')
    expect(url.pathname).toBe('/api/knowledge/github/setup/continue')
    expect(url.searchParams.get('oauth')).toBe('denied')
    expect(url.searchParams.get('setupId')).toBe(completionId)
  })
})

describe('Integrations OAuth completion', () => {
  it.each([undefined, 'denied'])(
    'returns the originating organization on completion: %s',
    async (error) => {
      mocks.consumeAttempt.mockResolvedValueOnce({
        ...attempt,
        returnTo: 'integrations',
        organizationId: 'organization-1',
        completionRedirect: true,
        completionId,
      })
      mocks.authenticate.mockResolvedValueOnce({ kind: 'credential_group_enrollment' })
      mocks.completeOAuth.mockResolvedValueOnce({ connectedOptionId: 'option-1' })
      const response = await handleCredentialGroupOAuthCallback({
        request: createMockRequest({
          url: 'https://sim.test/api/auth/oauth2/callback/github-repositories',
        }),
        provider: 'github-repositories',
        query: { state: 'cg_state', code: 'code-1', ...(error ? { error } : {}) },
        limited: null,
      })
      const destination = new URL(response.headers.get('location')!, 'https://sim.test')
      expect(destination.pathname).toBe('/credential-groups/complete')
      expect(destination.searchParams.get('completionId')).toBe(completionId)
      expect(destination.searchParams.get('organizationId')).toBe('organization-1')
      expect(destination.searchParams.get('oauth')).toBe(error ?? null)
    }
  )
})

describe('Slack return destination', () => {
  const forgedReturn = 'https://slack.com/app_redirect?app=AFORGED'

  function callbackWithForgedReturn() {
    return handleCredentialGroupOAuthCallback({
      request: createMockRequest({
        url: `https://sim.test/api/auth/oauth2/callback/github-repositories?state=cg_state&code=code-1&return=${encodeURIComponent(forgedReturn)}`,
      }),
      provider: 'github-repositories',
      query: { state: 'cg_state', code: 'code-1' },
      limited: null,
    })
  }

  beforeEach(() => {
    mocks.authenticate.mockResolvedValue({ kind: 'credential_group_enrollment' })
    mocks.completeOAuth.mockResolvedValue({ connectedOptionId: attempt.optionId })
  })

  it.each([
    { stored: undefined, expected: null },
    { stored: 'slack://open', expected: 'slack://open' },
  ])(
    'returns to $expected from the stored attempt, ignoring the callback query',
    async ({ stored, expected }) => {
      mocks.consumeAttempt.mockResolvedValueOnce({
        ...attempt,
        returnTo: 'connect',
        ...(stored ? { returnUrl: stored } : {}),
      })
      const response = await callbackWithForgedReturn()
      const destination = new URL(response.headers.get('location') ?? '', 'https://sim.test')
      expect(destination.pathname).toBe('/credential-groups/enroll/invitation-token')
      expect(destination.searchParams.get('return')).toBe(expected)
    }
  )
})
