/**
 * A view saved from the grid reaches the same use case as `/api/v2`, so it
 * leaves the same semantic audit entry, attributed to the signed-in member.
 */

import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import {
  tableApplicationContextMock,
  tableApplicationContextMockFns,
} from '@sim/testing/mocks/table-application-context.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TableDefinition } from '@/lib/table/types'

const { mockCreateTableView } = vi.hoisted(() => ({ mockCreateTableView: vi.fn() }))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/table/application/context', () => tableApplicationContextMock)
vi.mock('@/lib/table/views/service', () => ({
  createTableView: mockCreateTableView,
  TableViewValidationError: class extends Error {},
}))

import { POST } from '@/app/api/table/[tableId]/views/route'

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111'

const table = {
  id: 'table-1',
  name: 'People',
  workspaceId: WORKSPACE_ID,
  schema: { columns: [{ id: 'col-name', name: 'name', type: 'string' }] },
} as unknown as TableDefinition

describe('POST /api/table/[tableId]/views', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1' },
      session: { id: 'session-1' },
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')
    tableApplicationContextMockFns.mockResolveActiveTableContext.mockResolvedValue({
      tableId: table.id,
      table,
      workspaceId: WORKSPACE_ID,
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'owner-1',
    })
    mockCreateTableView.mockResolvedValue({
      id: 'view-1',
      tableId: table.id,
      name: 'Open leads',
      config: {},
      isDefault: true,
      createdBy: 'user-1',
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    })
  })

  it('records the view saved from the grid as a table update by the member', async () => {
    const response = await POST(
      createMockRequest({
        method: 'POST',
        url: 'http://localhost:3000/api/table/table-1/views',
        body: { workspaceId: WORKSPACE_ID, name: 'Open leads', config: {} },
      }),
      { params: Promise.resolve({ tableId: 'table-1' }) }
    )

    expect(response.status).toBe(200)
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledOnce()
    expect(auditMockFns.mockRecordAudit.mock.calls[0][0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      actorId: 'user-1',
      resourceId: 'table-1',
      description: 'Created view "Open leads" on table "People"',
    })
  })
})
