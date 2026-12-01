import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { syncDueDirectories, refreshDueSlackIdentities } = vi.hoisted(() => ({
  syncDueDirectories: vi.fn(),
  refreshDueSlackIdentities: vi.fn(),
}))
vi.mock('@/lib/auth/internal', () => authInternalMock)
vi.mock('@/lib/people/sync/runner', () => ({ syncDueDirectories }))
vi.mock('@/lib/people/slack-identities', () => ({ refreshDueSlackIdentities }))

import { GET } from '@/app/api/cron/people-directory-sync/route'

function sweep() {
  return GET(
    createMockRequest('GET', undefined, {}, 'http://localhost:3000/api/cron/people-directory-sync'),
    undefined
  )
}

describe('people directory sync cron', () => {
  beforeEach(() => {
    authInternalMockFns.mockVerifyCronAuth.mockReturnValue(null)
    syncDueDirectories.mockReset().mockResolvedValue({ attempted: 3 })
    refreshDueSlackIdentities.mockReset().mockResolvedValue({ refreshed: 2 })
  })

  it('reports a directory sync that succeeded when only the Slack identity sweep failed', async () => {
    refreshDueSlackIdentities.mockRejectedValue(new Error('connection terminated'))
    const response = await sweep()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      attempted: 3,
      slackIdentitiesRefreshed: 0,
      failed: ['slackIdentities'],
    })
  })

  it('fails the invocation for a failed directory sweep, still reporting the Slack refresh', async () => {
    syncDueDirectories.mockRejectedValue(new Error('connection terminated'))
    const response = await sweep()
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      attempted: 0,
      slackIdentitiesRefreshed: 2,
      failed: ['directories'],
    })
  })
})
