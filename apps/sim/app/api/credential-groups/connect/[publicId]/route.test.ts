/**
 * The connect page's confirmation POST enrolls the signed-in person, so it must only act on a
 * request a page on this origin sent, by a verified person within their rate limits. Failure
 * modes: a cross-site form post, a post from another origin whose browser sends no
 * `Sec-Fetch-Site`, a client that sends neither header, an IP over its bucket, a signed-out or
 * unverified session, a person over their connect-link limit, and a start that ends anywhere but
 * ready. Each must leave the person unenrolled (or send them back to the connect page, which
 * explains the outcome); a same-origin post goes through without leaking the minted link through
 * a cache or a Referer. No GET handler exists, so a link click or prefetch never confirms.
 */
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockStart, mockIpRateLimit, mockUserRateLimited } = vi.hoisted(() => ({
  mockStart: vi.fn(),
  mockIpRateLimit: vi.fn(),
  mockUserRateLimited: vi.fn(),
}))

vi.mock('@/lib/credential-groups/application/connect-target', () => ({
  startCredentialGroupConnect: { execute: mockStart },
}))
vi.mock('@/lib/credential-groups/rate-limit', () => ({
  enforcePublicCredentialGroupIpRateLimit: mockIpRateLimit,
  isCredentialGroupConnectUserRateLimited: mockUserRateLimited,
}))

import * as connectRoute from '@/app/api/credential-groups/connect/[publicId]/route'

const CONNECT_PATH = '/credential-groups/public-1/connect?provider=google-drive&return=slack'

function confirm(headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) {
  return connectRoute.POST(
    createMockRequest({
      method: 'POST',
      url: 'http://localhost:3000/api/credential-groups/connect/public-1?provider=google-drive&return=slack',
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
    mockIpRateLimit.mockResolvedValue(null)
    mockUserRateLimited.mockResolvedValue(false)
    mockStart.mockResolvedValue({ kind: 'ready', invitationToken: 'token-1', optionId: 'drive' })
  })

  it.each([
    ['a cross-site form post', { 'sec-fetch-site': 'cross-site' }],
    ['a same-site sibling origin', { 'sec-fetch-site': 'same-site' }],
    ['another origin with no Sec-Fetch-Site', { origin: 'https://attacker.example' }],
    ['a client sending neither header', {}],
  ])('refuses %s without enrolling anyone', async (_label, headers) => {
    const response = await confirm(headers)
    expect(response.status).toBe(403)
    expect(response.headers.get('location')).toBeNull()
    expect(mockStart).not.toHaveBeenCalled()
  })

  it('refuses an IP over its bucket without enrolling anyone', async () => {
    mockIpRateLimit.mockResolvedValueOnce(
      NextResponse.json({ error: 'Too many requests' }, { status: 429 })
    )
    const response = await confirm()
    expect(response.status).toBe(429)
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

  it('sends a person over their connect-link limit back without enrolling them', async () => {
    mockUserRateLimited.mockResolvedValueOnce(true)
    const response = await confirm()
    expect(response.headers.get('location')).toBe(CONNECT_PATH)
    expect(mockStart).not.toHaveBeenCalled()
  })

  it.each(['not_invited', 'revoked', 'unavailable', 'wrong_account'])(
    'sends a %s outcome back to the connect page to explain it',
    async (kind) => {
      mockStart.mockResolvedValueOnce({ kind })
      const response = await confirm()
      expect(response.status).toBe(303)
      expect(response.headers.get('location')).toBe(CONNECT_PATH)
    }
  )

  it('confirms enrollment and continues to the focused enrollment page, uncached and unreferred', async () => {
    const response = await confirm()
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toMatch(/^\/credential-groups\/enroll\/token-1\?/)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(mockStart.mock.calls[0]?.[0]?.input).toMatchObject({ confirmSelfEnrollment: true })
  })

  it('has no GET handler, so following or prefetching the URL never confirms', () => {
    expect('GET' in connectRoute).toBe(false)
  })
})
