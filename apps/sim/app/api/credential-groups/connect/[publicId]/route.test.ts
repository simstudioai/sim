/**
 * The connect page's confirmation POST enrolls the signed-in person, so it must only act on a
 * request a page on this origin sent. Failure modes: a cross-site form post, a post from another
 * origin whose browser sends no `Sec-Fetch-Site`, and a client that sends neither header, each of
 * which must be refused before the person is enrolled; a same-origin post must still go through.
 */
import { authMockFns } from '@sim/testing'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockStart } = vi.hoisted(() => ({ mockStart: vi.fn() }))

vi.mock('@/lib/credential-groups/application/connect-target', () => ({
  startCredentialGroupConnect: { execute: mockStart },
}))
vi.mock('@/lib/credential-groups/rate-limit', () => ({
  enforcePublicCredentialGroupIpRateLimit: async () => null,
  isCredentialGroupConnectUserRateLimited: async () => false,
}))

import { POST } from '@/app/api/credential-groups/connect/[publicId]/route'

function confirm(headers: Record<string, string>) {
  return POST(
    createMockRequest({
      method: 'POST',
      url: 'http://localhost:3000/api/credential-groups/connect/public-1?provider=google-drive',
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
    mockStart.mockResolvedValue({ kind: 'ready', invitationToken: 'token-1', optionId: 'drive' })
  })

  it.each([
    ['a cross-site form post', { 'sec-fetch-site': 'cross-site' }],
    ['a same-site sibling origin', { 'sec-fetch-site': 'same-site' }],
    ['another origin with no Sec-Fetch-Site', { origin: 'https://attacker.example' }],
    ['a client sending neither header', {}],
  ])('refuses %s', async (_label, headers) => {
    const response = await confirm(headers)
    expect(response.status).toBe(403)
    expect(response.headers.get('location')).toBeNull()
  })

  it('continues a same-origin post to the enrollment page', async () => {
    const response = await confirm({ 'sec-fetch-site': 'same-origin' })
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toMatch(/^\/credential-groups\/enroll\/token-1\?/)
  })
})
