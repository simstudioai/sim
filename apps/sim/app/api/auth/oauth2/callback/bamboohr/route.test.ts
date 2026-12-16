import { createMockRequest } from '@sim/testing'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { getAllMockLoggers, getMockLogger } from '@sim/testing/mocks/logger.mock'
import { urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { expect, it, vi } from 'vitest'

const { mockComplete } = vi.hoisted(() => ({ mockComplete: vi.fn() }))

vi.mock('@/lib/credentials/application/complete-bamboohr-connection', () => ({
  completeBambooHRConnection: mockComplete,
}))

import { createBambooHROAuthState } from '@/lib/oauth/bamboohr-state'
import { GET } from '@/app/api/auth/oauth2/callback/bamboohr/route'

it('logs a failed connection as an error, which the logger redacts bound token values from', async () => {
  urlsMockFns.mockGetBaseUrl.mockReturnValue('https://sim.test')
  authMockFns.mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 's-1' } })
  const failure = new Error('Failed query: insert into "account"\nparams: live-access-token')
  mockComplete.mockRejectedValue(failure)
  const query = new URLSearchParams({
    code: 'code',
    state: createBambooHROAuthState({
      userId: 'user-1',
      companyDomain: 'acme',
      draftId: 'draft-1',
    }),
  })

  const response = await GET(
    createMockRequest(
      'GET',
      undefined,
      undefined,
      `https://sim.test/api/auth/oauth2/callback/bamboohr?${query}`
    ),
    { params: Promise.resolve({}) }
  )

  expect(response.headers.get('location')).toContain('error=bamboohr_callback_error')
  expect(getMockLogger('BambooHRCallback').error.mock.calls.flat()).toContainEqual({
    error: failure,
  })
  const logged = getAllMockLoggers().flatMap(({ error, warn, info }) =>
    [error, warn, info].flatMap(({ mock }) => mock.calls)
  )
  // An Error's message is redacted by the logger; a string field's is not.
  expect(JSON.stringify(logged)).not.toContain('live-access-token')
})
