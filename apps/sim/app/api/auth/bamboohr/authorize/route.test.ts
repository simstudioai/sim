import { createMockRequest, resetEnvMock, setEnv } from '@sim/testing'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseBambooHROAuthState } from '@/lib/oauth/bamboohr-state'
import { GET } from '@/app/api/auth/bamboohr/authorize/route'

function authorize(query: Record<string, string>) {
  return GET(
    createMockRequest(
      'GET',
      undefined,
      undefined,
      `https://sim.test/api/auth/bamboohr/authorize?${new URLSearchParams(query)}`
    ),
    { params: Promise.resolve({}) }
  )
}

describe('BambooHR authorize', () => {
  beforeEach(() => {
    urlsMockFns.mockGetBaseUrl.mockReturnValue('https://sim.test')
    authMockFns.mockGetSession.mockResolvedValue({ user: { id: 'user-1' } })
    setEnv({ BAMBOOHR_CLIENT_ID: 'client-id', BAMBOOHR_CLIENT_SECRET: 'client-secret' })
  })
  afterEach(resetEnvMock)

  it('does nothing on a deployment without a BambooHR app', async () => {
    setEnv({ BAMBOOHR_CLIENT_ID: undefined, BAMBOOHR_CLIENT_SECRET: undefined })
    const response = await authorize({ draftId: 'draft-1', companyDomain: 'acme' })
    expect(response.status).toBe(404)
  })

  it('asks again instead of redirecting to a host that is not a customer account', async () => {
    const response = await authorize({ draftId: 'draft-1', companyDomain: 'evil.com' })
    expect(response.status).toBe(400)
    expect(response.headers.get('location')).toBeNull()
    expect(await response.text()).not.toContain('evil.com')
  })

  it('drops a return URL on another origin', async () => {
    const response = await authorize({
      draftId: 'draft-1',
      companyDomain: 'acme',
      returnUrl: 'https://evil.com/phish',
    })
    const location = new URL(response.headers.get('location') ?? '')
    expect(location.origin).toBe('https://acme.bamboohr.com')
    const state = parseBambooHROAuthState({
      state: location.searchParams.get('state') ?? '',
      userId: 'user-1',
    })
    expect(state.companyDomain).toBe('acme')
    expect(state.returnUrl).toBeUndefined()
  })
})
