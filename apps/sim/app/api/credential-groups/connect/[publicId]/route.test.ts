/**
 * The connect page's Connect POST enrolls or binds the signed-in person and mints their link, so
 * it must only act on a request a page on this origin sent, by a verified person within their
 * rate limit. Failure modes: a cross-site form post, a post from another origin whose browser
 * sends no `Sec-Fetch-Site`, a client that sends neither header, a malformed query, a signed-out
 * or unverified session, a person over their limit, a limiter outage, and a start that ends
 * anywhere but started. Each leaves the person untouched and goes back to the connect page (with
 * `error` for a malformed or cross-origin request, a limit or an outage), never to raw JSON; a
 * started connection goes straight to the provider's OAuth start without leaking the minted link
 * through a cache or a Referer. No GET handler exists, so a link click or prefetch never starts
 * anything.
 */
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockStart, mockUserRateLimit } = vi.hoisted(() => ({
  mockStart: vi.fn(),
  mockUserRateLimit: vi.fn(),
}))

vi.mock('@/lib/credential-groups/application/connect-target', () => ({
  startCredentialGroupConnect: { execute: mockStart },
}))
vi.mock('@/lib/messaging/email/verification', () => ({
  isEmailVerificationEffectivelyEnabled: () => true,
}))
vi.mock('@/lib/credential-groups/rate-limit', () => ({
  checkCredentialGroupConnectUserRateLimit: mockUserRateLimit,
}))

import * as connectRoute from '@/app/api/credential-groups/connect/[publicId]/route'

const CONNECT_PATH = '/credential-groups/public-1/connect?provider=google-drive&return=slack'

function confirm(
  headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' },
  query = 'provider=google-drive&return=slack'
) {
  return connectRoute.POST(
    createMockRequest({
      method: 'POST',
      url: `http://localhost:3000/api/credential-groups/connect/public-1?${query}`,
      headers,
    }),
    { params: Promise.resolve({ publicId: 'public-1' }) }
  )
}

describe('POST /api/credential-groups/connect/[publicId]', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1', emailVerified: true },
      session: { id: 'session-1' },
    })
    mockUserRateLimit.mockResolvedValue('allowed')
    mockStart.mockResolvedValue({ kind: 'started', invitationToken: 'token-1', optionId: 'drive' })
  })

  it.each([
    ['a cross-site form post', { 'sec-fetch-site': 'cross-site' }],
    ['a same-site sibling origin', { 'sec-fetch-site': 'same-site' }],
    ['another origin with no Sec-Fetch-Site', { origin: 'https://attacker.example' }],
    ['a client sending neither header', {}],
  ])('sends %s back to try again, without enrolling anyone', async (_label, headers) => {
    const response = await confirm(headers)
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(`${CONNECT_PATH}&error=try_again`)
    expect(mockStart).not.toHaveBeenCalled()
  })

  it.each([
    ['no provider', 'return=slack'],
    ['an oversized option', `provider=google-drive&optionId=${'x'.repeat(200)}&return=slack`],
  ])('sends a request with %s back as unavailable, never as JSON', async (_label, query) => {
    const response = await confirm(undefined, query)
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      '/credential-groups/public-1/connect?error=unavailable&return=slack'
    )
    expect(mockUserRateLimit).not.toHaveBeenCalled()
    expect(mockStart).not.toHaveBeenCalled()
  })

  it.each([
    ['a signed-out visitor', null],
    [
      'an unverified session',
      { user: { id: 'user-1', emailVerified: false }, session: { id: 'session-1' } },
    ],
  ])('sends %s back to the connect page without enrolling them', async (_label, session) => {
    authMockFns.mockGetSession.mockResolvedValueOnce(session)
    const response = await confirm()
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(CONNECT_PATH)
    expect(mockStart).not.toHaveBeenCalled()
  })

  it.each([
    ['over their limit', 'limited', 'rate_limited'],
    ['during a limiter outage', 'unavailable', 'try_again'],
  ])(
    'sends a person %s back with the reason, without enrolling them',
    async (_label, limit, error) => {
      mockUserRateLimit.mockResolvedValueOnce(limit)
      const response = await confirm()
      expect(response.headers.get('location')).toBe(`${CONNECT_PATH}&error=${error}`)
      expect(mockStart).not.toHaveBeenCalled()
    }
  )

  it.each(['not_invited', 'revoked', 'expired', 'different_email', 'unavailable', 'wrong_account'])(
    'sends a %s outcome back to the connect page to explain it',
    async (kind) => {
      mockStart.mockResolvedValueOnce({ kind })
      const response = await confirm()
      expect(response.status).toBe(303)
      expect(response.headers.get('location')).toBe(CONNECT_PATH)
    }
  )

  it('goes straight to the OAuth start for the started option, uncached and unreferred', async () => {
    const response = await confirm()
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      '/api/credential-groups/enroll/token-1/oauth/drive?origin=connect&return=slack'
    )
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('has no GET handler, so following or prefetching the URL never confirms', () => {
    expect('GET' in connectRoute).toBe(false)
  })
})
