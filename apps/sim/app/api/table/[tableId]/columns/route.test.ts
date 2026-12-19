/**
 * The editor's column changes reach the same use case as `/api/v2`, so they
 * leave the same semantic audit entry, attributed to the signed-in member.
 */

import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { tableMock, tableMockFns } from '@sim/testing/mocks/table.mock'
import {
  tableApplicationContextMock,
  tableApplicationContextMockFns,
} from '@sim/testing/mocks/table-application-context.mock'
import { tableEventsMock } from '@sim/testing/mocks/table-events.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TableDefinition } from '@/lib/table/types'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/table', () => tableMock)
vi.mock('@/lib/table/application/context', () => tableApplicationContextMock)
vi.mock('@/lib/table/events', () => tableEventsMock)

import { POST } from '@/app/api/table/[tableId]/columns/route'

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111'

const table = {
  id: 'table-1',
  name: 'People',
  workspaceId: WORKSPACE_ID,
  schema: { columns: [{ id: 'col-name', name: 'name', type: 'string' }] },
  metadata: null,
} as unknown as TableDefinition

describe('POST /api/table/[tableId]/columns', () => {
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
    tableMockFns.mockAddTableColumn.mockResolvedValue({
      ...table,
      schema: {
        columns: [...table.schema.columns, { id: 'col-age', name: 'age', type: 'number' }],
      },
    })
  })

  it('records the column added from the editor as a table update by the member', async () => {
    const response = await POST(
      createMockRequest({
        method: 'POST',
        url: 'http://localhost:3000/api/table/table-1/columns',
        body: { workspaceId: WORKSPACE_ID, column: { name: 'age', type: 'number' } },
      }),
      { params: Promise.resolve({ tableId: 'table-1' }) }
    )

    expect(response.status).toBe(200)
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledOnce()
    expect(auditMockFns.mockRecordAudit.mock.calls[0][0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      actorId: 'user-1',
      resourceId: 'table-1',
      description: 'Added column "age" to table "People"',
    })
  })
})
