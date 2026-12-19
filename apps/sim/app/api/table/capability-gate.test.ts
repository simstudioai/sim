/**
 * The raw routes under `/api/table/**` that still authorize through
 * `checkAccess` predate the operation boundary, so the authorization funnel that
 * applies `tables.use` to `tableOperations` never reaches them. These pin the
 * gate `checkAccess` carries, on a write path (archiving a table) and a read path
 * (the active dispatches), against the real `checkAccess` and `accessError`
 * rather than a mock of them.
 */
import {
  hybridAuthMockFns,
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  resetPermissionGroupScopeMock,
} from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { tableMock, tableMockFns } from '@sim/testing/mocks/table.mock'
import { tableEventsMock } from '@sim/testing/mocks/table-events.mock'
import { workspacesUtilsMock } from '@sim/testing/mocks/workspaces-utils.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockListActiveDispatches, mockPerformDeleteTable } = vi.hoisted(() => ({
  mockListActiveDispatches: vi.fn(),
  mockPerformDeleteTable: vi.fn(),
}))

/** The shape `checkAccess` reads: the viewer's permission plus the workspace it just loaded. */
function workspaceAccess(permission: string | null, organizationId: string | null = 'org-1') {
  return {
    exists: true,
    hasAccess: permission !== null,
    canWrite: permission === 'admin' || permission === 'write',
    canAdmin: permission === 'admin',
    workspace: { id: 'ws-1', organizationId },
    permission,
  }
}

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

vi.mock('@/lib/table', () => tableMock)
vi.mock('@/lib/table/events', () => tableEventsMock)
vi.mock('@/lib/table/dispatcher', () => ({
  listActiveDispatches: mockListActiveDispatches,
  countRunningCells: vi.fn(),
}))
vi.mock('@/lib/table/orchestration', () => ({ performDeleteTable: mockPerformDeleteTable }))
vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)
vi.mock('@/lib/workspaces/utils', () => workspacesUtilsMock)

import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { GET } from '@/app/api/table/[tableId]/dispatches/route'
import { DELETE } from '@/app/api/table/[tableId]/route'

const { mockGetTableById } = tableMockFns
const { mockCheckWorkspaceAccess } = permissionsMockFns

const USER_ID = 'user-1'
const TABLE_ID = '22222222-2222-4222-8222-222222222222'
const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111'

const TABLE = {
  id: TABLE_ID,
  name: 'expenses',
  workspaceId: WORKSPACE_ID,
  rowCount: 0,
  schema: { columns: [] },
}

function archiveTable() {
  return DELETE(
    createMockRequest({
      method: 'DELETE',
      url: `http://localhost/api/table/${TABLE_ID}?workspaceId=${WORKSPACE_ID}`,
    }),
    createRouteContext({ tableId: TABLE_ID })
  )
}

function listDispatches() {
  return GET(
    createMockRequest({ url: `http://localhost/api/table/${TABLE_ID}/dispatches` }),
    createRouteContext({ tableId: TABLE_ID })
  )
}

describe('tables.use gate on the raw /api/table routes', () => {
  beforeEach(() => {
    resetPermissionGroupScopeMock()
    hybridAuthMockFns.mockCheckSessionOrInternalAuth.mockResolvedValue({
      success: true,
      userId: USER_ID,
      authType: 'session',
    })
    mockGetTableById.mockResolvedValue(TABLE)
    mockCheckWorkspaceAccess.mockResolvedValue(workspaceAccess('admin'))
    mockPerformDeleteTable.mockResolvedValue({ success: true })
    mockListActiveDispatches.mockResolvedValue([])
  })

  describe('when the group withholds Tables', () => {
    beforeEach(() => {
      permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        hideTablesTab: true,
      })
    })

    it('refuses archiving the table, and never archives it', async () => {
      const response = await archiveTable()

      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({
        error: "The Tables module is not available under your organization's permission group",
        details: { code: 'PERMISSION_GROUP_CAPABILITY_BLOCKED' },
      })
      expect(mockPerformDeleteTable).not.toHaveBeenCalled()
    })

    it('refuses the read path, and never reads the dispatches', async () => {
      const response = await listDispatches()

      expect(response.status).toBe(403)
      expect((await response.json()).details).toEqual({
        code: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      })
      expect(mockListActiveDispatches).not.toHaveBeenCalled()
    })

    it('still conceals a table the caller cannot reach, rather than naming the capability', async () => {
      mockCheckWorkspaceAccess.mockResolvedValue(workspaceAccess(null))

      const response = await listDispatches()

      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: 'Access denied' })
    })
  })
})
