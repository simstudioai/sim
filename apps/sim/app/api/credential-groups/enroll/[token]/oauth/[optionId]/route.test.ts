import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  startOAuth: vi.fn(),
  ipRateLimit: vi.fn(),
  enrollmentRateLimit: vi.fn(),
}))

vi.mock('@/lib/credential-groups/application/enrollment-auth', () => ({
  authenticateCredentialGroupEnrollment: mocks.authenticate,
}))

vi.mock('@/lib/credential-groups/application/public-enrollment', () => ({
  startPublicCredentialGroupOAuth: { execute: mocks.startOAuth },
}))

vi.mock('@/lib/credential-groups/rate-limit', () => ({
  enforcePublicCredentialGroupOAuthStartIpRateLimit: mocks.ipRateLimit,
  enforceCredentialGroupEnrollmentOAuthRateLimit: mocks.enrollmentRateLimit,
}))

import { GET } from '@/app/api/credential-groups/enroll/[token]/oauth/[optionId]/route'

const principal = {
  kind: 'credential_group_enrollment',
  workspaceId: 'workspace-1',
  credentialGroupId: 'group-1',
  enrollmentId: 'enrollment-1',
  email: 'alex@example.com',
  invitationTokenHash: 'hash-1',
} as const
const context = {
  params: Promise.resolve({ token: 'invitation-token', optionId: 'option-1' }),
}

function request(query = '') {
  return new NextRequest(
    `http://localhost:3000/api/credential-groups/enroll/invitation-token/oauth/option-1${query}`
  )
}

describe('credential group OAuth start route', () => {
  beforeEach(() => {
    mocks.ipRateLimit.mockResolvedValue(null)
    mocks.enrollmentRateLimit.mockResolvedValue(null)
    mocks.authenticate.mockResolvedValue(principal)
    mocks.startOAuth.mockResolvedValue({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=state-1',
    })
  })

  it.each(['search', 'accounts'] as const)(
    'forwards only a closed return context to the authorized operation: %s',
    async (origin) => {
      await GET(request(`?origin=${origin}`), context)
      expect(mocks.startOAuth).toHaveBeenCalledWith(
        expect.objectContaining({
          principal,
          input: { invitationToken: 'invitation-token', optionId: 'option-1', origin },
        })
      )
      mocks.startOAuth.mockClear()
      const response = await GET(request('?origin=https://external.test'), context)
      expect(response.status).toBe(400)
      expect(mocks.startOAuth).not.toHaveBeenCalled()
    }
  )

  it.each(['ip', 'enrollment', 'unavailable', 'configuration'])(
    'preserves exact Search focus after %s failure',
    async (failure) => {
      if (failure === 'ip') {
        mocks.authenticate.mockResolvedValue(null)
        mocks.ipRateLimit.mockResolvedValue(NextResponse.json({}, { status: 429 }))
      }
      if (failure === 'enrollment')
        mocks.enrollmentRateLimit.mockResolvedValue(NextResponse.json({}, { status: 429 }))
      if (failure === 'unavailable') mocks.authenticate.mockResolvedValue(null)
      if (failure === 'configuration')
        mocks.startOAuth.mockRejectedValue(new Error('Unavailable configuration'))
      const response = await GET(request('?origin=search'), context)
      const location = new URL(response.headers.get('location')!, 'http://localhost')
      expect(location.pathname).toBe('/credential-groups/enroll/invitation-token')
      expect(location.searchParams.get('optionId')).toBe('option-1')
      expect(location.searchParams.get('origin')).toBe('search')
      expect(location.searchParams.get('oauth')).toBe(
        failure === 'ip' || failure === 'enrollment' ? 'rate_limited' : 'unavailable'
      )
    }
  )

  it('holds a signed-in start to its enrollment budget, not the shared IP bucket', async () => {
    mocks.ipRateLimit.mockResolvedValue(NextResponse.json({}, { status: 429 }))

    const response = await GET(request(), context)

    expect(response.headers.get('location')).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth?state=state-1'
    )
    expect(mocks.ipRateLimit).not.toHaveBeenCalled()
  })

  it('returns an unauthenticated start over its IP bucket to its enrollment page', async () => {
    mocks.authenticate.mockResolvedValue(null)
    mocks.ipRateLimit.mockResolvedValue(NextResponse.json({}, { status: 429 }))

    const response = await GET(request(), context)

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(
      '/credential-groups/enroll/invitation-token?oauth=rate_limited'
    )
  })
})
