import { authMockFns } from '@sim/testing/mocks/auth.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { workspaceContextMock } from '@sim/testing/mocks/workspace-context.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  expandFolderIdsWithDescendants: vi.fn(),
  readLogStatsBounds: vi.fn(),
  readLogStatsSegments: vi.fn(),
}))

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)

vi.mock('@/lib/logs/folder-expansion', () => ({
  expandFolderIdsWithDescendants: mocks.expandFolderIdsWithDescendants,
}))

vi.mock('@/lib/logs/stats-queries', () => ({
  readLogStatsBounds: mocks.readLogStatsBounds,
  readLogStatsSegments: mocks.readLogStatsSegments,
}))

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

import { capabilityRefusal } from '@/lib/permission-groups/capabilities'
import { GET } from '@/app/api/logs/stats/route'

const resolveGroupConfigMock = permissionGroupScopeMockFns.mockResolvePermissionGroupConfig

function makeRequest(query = '') {
  return createMockRequest({
    url: `http://localhost:3000/api/logs/stats?workspaceId=workspace-1${query}`,
  })
}

describe('GET /api/logs/stats', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1' },
      session: { id: 'session-1' },
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('read')
    mocks.readLogStatsBounds.mockResolvedValue({
      minStartedAt: new Date('2026-08-01T00:00:00.000Z'),
      maxStartedAt: new Date('2026-08-02T00:00:00.000Z'),
    })
    mocks.readLogStatsSegments.mockResolvedValue([])
    resolveGroupConfigMock.mockResolvedValue(null)
  })

  it('refuses a cost-filtered read when the group withholds spend', async () => {
    resolveGroupConfigMock.mockResolvedValue({ hideCostInfo: true })

    const response = await GET(makeRequest('&costOperator=%3E&costValue=0.5'))

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ error: capabilityRefusal('logs.cost') })
    expect(mocks.readLogStatsBounds).not.toHaveBeenCalled()
  })

  it('refuses a caller with no access to the workspace instead of answering with zeroed stats', async () => {
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue(null)

    const response = await GET(makeRequest())

    expect(response.status).toBe(403)
    expect(mocks.readLogStatsBounds).not.toHaveBeenCalled()
  })
})
