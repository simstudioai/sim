import { workspace } from '@sim/db/schema'
import {
  authMockFns,
  createMockRequest,
  createSession,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import {
  organizationAuthorizationMock,
  organizationAuthorizationMockFns,
} from '@sim/testing/mocks/organization-authorization.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/application/organization-authorization', () => organizationAuthorizationMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

import { GET } from '@/app/api/organizations/[id]/workspaces/route'

const longName = 'Workspace '.repeat(45)

function request(query: string) {
  return GET(
    createMockRequest(
      'GET',
      undefined,
      {},
      `http://localhost/api/organizations/org-1/workspaces${query}`
    ),
    createRouteContext({ id: 'org-1' })
  )
}

beforeEach(() => {
  resetDbChainMock()
  authMockFns.mockGetSession.mockResolvedValue({
    ...createSession({ userId: 'admin' }),
    session: { id: 'session' },
  })
  organizationAuthorizationMockFns.mockAuthorizeOrganizationOperation.mockResolvedValue({
    userId: 'admin',
    organizationId: 'org-1',
    role: 'admin',
  })
  permissionGroupsResolveMockFns.mockIsOrganizationPermissionRegimeActive.mockResolvedValue(true)
})

describe('GET /api/organizations/[id]/workspaces', () => {
  it('loads the page after a workspace with a 450-character name', async () => {
    queueTableRows(workspace, [
      { id: 'workspace-a', name: longName },
      { id: 'workspace-b', name: `${longName}b` },
    ])
    const first = await request('?limit=1&includeArchived=false')
    expect(first.status).toBe(200)
    const { nextCursor } = await first.json()
    expect(nextCursor.length).toBeGreaterThan(512)

    queueTableRows(workspace, [{ id: 'workspace-b', name: `${longName}b` }])
    const next = await request(
      `?limit=1&includeArchived=false&cursor=${encodeURIComponent(nextCursor)}`
    )
    expect(next.status).toBe(200)
    expect(await next.json()).toEqual({
      workspaces: [{ id: 'workspace-b', name: `${longName}b` }],
      nextCursor: null,
    })
  })
})
