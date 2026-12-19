/**
 * The editor's custom-tool routes are adapters over the custom-tool use cases,
 * so the seams mocked here are the workspace context, the workspace role
 * resolver, the governing permission-group config, and the tool manager.
 */
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  resetPermissionGroupScopeMock,
} from '@sim/testing/mocks/permission-group-scope.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceUploadsMock,
  workspaceUploadsMockFns,
} from '@sim/testing/mocks/workspace-uploads.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const manager = vi.hoisted(() => ({
  listCustomTools: vi.fn(),
  upsertCustomTools: vi.fn(),
  getAvailableCustomTool: vi.fn(),
  deleteAvailableCustomTool: vi.fn(),
  getAvailableCustomToolsByIds: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/uploads/contexts/workspace', () => workspaceUploadsMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)
vi.mock('@/lib/workflows/custom-tools/operations', () => ({
  ...manager,
  deleteWorkspaceCustomTool: vi.fn(),
  getWorkspaceCustomTool: vi.fn(),
  getWorkspaceCustomToolByTitle: vi.fn(),
  listWorkspaceCustomTools: vi.fn(),
  updateWorkspaceCustomTool: vi.fn(),
}))

import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { DELETE, GET, POST } from '@/app/api/tools/custom/route'

const WORKSPACE_ID = 'workspace-1'
const URL_BASE = 'http://localhost:3000/api/tools/custom'

const tool = {
  id: 'tool-1',
  workspaceId: WORKSPACE_ID,
  userId: 'user-1',
  title: 'lookup_order',
  schema: {
    type: 'function',
    function: { name: 'lookup_order', parameters: { type: 'object', properties: {} } },
  },
  code: 'return 1',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
}

const requests = {
  GET: () => GET(createMockRequest({ url: `${URL_BASE}?workspaceId=${WORKSPACE_ID}` })),
  POST: () =>
    POST(
      createMockRequest({
        method: 'POST',
        url: URL_BASE,
        body: {
          workspaceId: WORKSPACE_ID,
          tools: [{ title: tool.title, schema: tool.schema, code: tool.code }],
        },
      })
    ),
  DELETE: () =>
    DELETE(
      createMockRequest({
        method: 'DELETE',
        url: `${URL_BASE}?id=${tool.id}&workspaceId=${WORKSPACE_ID}`,
      })
    ),
}

describe('/api/tools/custom', () => {
  beforeEach(() => {
    resetPermissionGroupScopeMock()
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1', name: 'Member', email: 'member@example.com' },
      session: { id: 'session-1' },
    })
    workspaceUploadsMockFns.mockLoadActiveWorkspaceContext.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      workspaceOrganizationId: 'org-1',
      allowPersonalApiKeys: true,
      billedAccountUserId: 'owner-1',
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')
    manager.listCustomTools.mockResolvedValue([tool])
    manager.upsertCustomTools.mockResolvedValue([tool])
    manager.getAvailableCustomTool.mockResolvedValue(tool)
    manager.deleteAvailableCustomTool.mockResolvedValue(true)
    manager.getAvailableCustomToolsByIds.mockResolvedValue([])
  })

  it.each([
    { method: 'GET' as const, touched: manager.listCustomTools },
    { method: 'POST' as const, touched: manager.upsertCustomTools },
    { method: 'DELETE' as const, touched: manager.deleteAvailableCustomTool },
  ])(
    'refuses $method to a member whose permission group disables custom tools',
    async ({ method, touched }) => {
      permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        disableCustomTools: true,
      })

      const response = await requests[method]()

      expect(response.status).toBe(403)
      expect(touched).not.toHaveBeenCalled()
    }
  )

  it('refuses a read-only member a save', async () => {
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('read')

    const response = await requests.POST()

    expect(response.status).toBe(403)
    expect(manager.upsertCustomTools).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'a title the workspace already holds',
      error: new Error('A tool with the title "lookup_order" already exists in this workspace'),
    },
    {
      name: 'a unique violation from a concurrent save',
      error: Object.assign(new Error('duplicate key value violates unique constraint'), {
        code: '23505',
      }),
    },
  ])('answers $name with 409, not 500', async ({ error }) => {
    manager.upsertCustomTools.mockRejectedValueOnce(error)

    const response = await requests.POST()

    expect(response.status).toBe(409)
  })

  /**
   * A personal tool keeps no workspace, so the write's result does not name it; a
   * workspace tool sharing its title must not be audited as created in its place.
   */
  it('audits an edit to a personal tool as an update of that tool', async () => {
    const personal = { ...tool, id: 'personal-1', workspaceId: null }
    manager.getAvailableCustomToolsByIds.mockResolvedValue([personal])

    const response = await POST(
      createMockRequest({
        method: 'POST',
        url: URL_BASE,
        body: {
          workspaceId: WORKSPACE_ID,
          tools: [{ id: personal.id, title: tool.title, schema: tool.schema, code: tool.code }],
        },
      })
    )

    expect(response.status).toBe(200)
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledOnce()
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'custom_tool.updated',
        resourceId: personal.id,
        workspaceId: null,
      })
    )
  })
})
