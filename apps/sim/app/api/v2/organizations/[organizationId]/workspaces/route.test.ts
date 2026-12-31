import type { Principal } from '@sim/auth/principal'
import { member, workspace } from '@sim/db/schema'
import {
  dbChainMockFns,
  queueTableRows,
  resetDbChainMock,
  V2_OPERATION_RATE_LIMIT_ALLOWED,
  V2_PREAUTH_RATE_LIMIT_ALLOWED,
  v2ApiKeyAuthModuleMock,
  v2RateLimiterModuleMock,
  v2RouteMocks,
} from '@sim/testing'
import { createPersonalApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/server/routes/v2-api-key-auth', () => v2ApiKeyAuthModuleMock)
vi.mock('@/lib/core/rate-limiter', () => v2RateLimiterModuleMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

import { GET } from '@/app/api/v2/organizations/[organizationId]/workspaces/route'

const principal: Principal = createPersonalApiKeyPrincipal({ userId: 'actor', keyId: 'key' })
const params = { organizationId: 'organization' }
const memberWorkspace = (id: string) => ({
  id,
  name: `${id} workspace`,
  memberUserId: `${id}-user`,
  managedByOrganization: false,
  retiredAt: null,
  memberName: `${id} member`,
  memberEmail: `${id}@example.com`,
})

function request(query: string) {
  return GET(
    createMockRequest({
      url: `http://localhost/api/v2/organizations/organization/workspaces${query}`,
      headers: { 'x-api-key': 'key', 'x-forwarded-for': '127.0.0.1' },
    }),
    createRouteContext(params)
  )
}

beforeEach(() => {
  resetDbChainMock()
  v2RouteMocks.authenticate.mockResolvedValue({
    principal,
    keyType: 'personal',
    rateLimitSubjectIds: ['key:key'],
    rateLimitSubscription: null,
  })
  v2RouteMocks.preauthRate.mockResolvedValue(V2_PREAUTH_RATE_LIMIT_ALLOWED)
  v2RouteMocks.operationRate.mockResolvedValue(V2_OPERATION_RATE_LIMIT_ALLOWED)
  permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization.mockResolvedValue(null)
})

describe('organization workspace directory', () => {
  it('binds a cursor to the kind, status, and member it was read under', async () => {
    queueTableRows(member, [{ role: 'admin' }])
    queueTableRows(workspace, [memberWorkspace('a'), memberWorkspace('b')])
    const first = await request('?kind=member&status=active&limit=1')
    expect(first.status).toBe(200)
    const payload = await first.json()
    expect(payload.data).toEqual([
      {
        id: 'a',
        name: 'a workspace',
        kind: 'member',
        retiredAt: null,
        member: { userId: 'a-user', name: 'a member', email: 'a@example.com' },
      },
    ])
    const cursor = encodeURIComponent(payload.nextCursor)

    for (const query of [
      `?kind=team&status=active&cursor=${cursor}`,
      `?status=active&cursor=${cursor}`,
      `?kind=member&status=retired&cursor=${cursor}`,
      `?kind=member&status=active&memberUserId=b-user&cursor=${cursor}`,
    ]) {
      const selects = dbChainMockFns.select.mock.calls.length
      expect((await request(query)).status).toBe(400)
      expect(dbChainMockFns.select).toHaveBeenCalledTimes(selects)
    }

    queueTableRows(member, [{ role: 'admin' }])
    queueTableRows(workspace, [memberWorkspace('b')])
    const next = await request(`?kind=member&status=active&limit=1&cursor=${cursor}`)
    expect(next.status).toBe(200)
    expect((await next.json()).nextCursor).toBeNull()
  })
})
