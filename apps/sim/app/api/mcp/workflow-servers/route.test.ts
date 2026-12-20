/**
 * The editor's workflow-MCP write routes are adapters over the
 * `mcp_servers.workflow_deployments.*` use cases, which require workspace admin.
 * These run the real routes and use cases; only the session, the workspace
 * context, the role resolver, the server row, and the orchestration that writes
 * are mocked.
 */
import { createRouteContext } from '@sim/testing/helpers/http'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { queueTableRows, resetDbChainMock } from '@sim/testing/mocks/database.mock'
import { mcpPubsubMock } from '@sim/testing/mocks/mcp-pubsub.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { schemaMock } from '@sim/testing/mocks/schema.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const orchestration = vi.hoisted(() => ({
  performCreateWorkflowMcpServer: vi.fn(),
  performCreateWorkflowMcpTool: vi.fn(),
  performDeleteWorkflowMcpServer: vi.fn(),
  performDeleteWorkflowMcpTool: vi.fn(),
  performUpdateWorkflowMcpServer: vi.fn(),
  performUpdateWorkflowMcpTool: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@/lib/mcp/orchestration', () => orchestration)
vi.mock('@/lib/mcp/pubsub', () => mcpPubsubMock)

import {
  DELETE as deleteServer,
  PATCH as updateServer,
} from '@/app/api/mcp/workflow-servers/[id]/route'
import {
  DELETE as deleteTool,
  PATCH as updateTool,
} from '@/app/api/mcp/workflow-servers/[id]/tools/[toolId]/route'
import { POST } from '@/app/api/mcp/workflow-servers/route'

const WORKSPACE_ID = 'workspace-1'
const SERVER_ID = 'server-1'
const TOOL_ID = 'tool-1'
const BASE = 'http://localhost:3000/api/mcp/workflow-servers'

const server = {
  id: SERVER_ID,
  workspaceId: WORKSPACE_ID,
  createdBy: 'admin-1',
  name: 'Production MCP',
  description: null,
  isPublic: false,
  deletedAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
}

const tool = {
  id: TOOL_ID,
  serverId: SERVER_ID,
  workflowId: 'workflow-1',
  toolName: 'lookup_order',
  toolDescription: null,
  parameterSchema: { type: 'object', properties: {} },
  parameterDescriptionOverrides: {},
  archivedAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
}

const serverParams = createRouteContext({ id: SERVER_ID })
const toolParams = createRouteContext({ id: SERVER_ID, toolId: TOOL_ID })
const query = `?workspaceId=${WORKSPACE_ID}`

const handlers = {
  'create a server': {
    call: () =>
      POST(
        createMockRequest({
          method: 'POST',
          url: BASE,
          body: { workspaceId: WORKSPACE_ID, name: 'Production MCP' },
        }),
        createRouteContext({})
      ),
    write: orchestration.performCreateWorkflowMcpServer,
  },
  'update a server': {
    call: () =>
      updateServer(
        createMockRequest({
          method: 'PATCH',
          url: `${BASE}/${SERVER_ID}${query}`,
          body: { name: 'Renamed' },
        }),
        serverParams
      ),
    write: orchestration.performUpdateWorkflowMcpServer,
  },
  'delete a server': {
    call: () =>
      deleteServer(
        createMockRequest({ method: 'DELETE', url: `${BASE}/${SERVER_ID}${query}` }),
        serverParams
      ),
    write: orchestration.performDeleteWorkflowMcpServer,
  },
  'update a tool': {
    call: () =>
      updateTool(
        createMockRequest({
          method: 'PATCH',
          url: `${BASE}/${SERVER_ID}/tools/${TOOL_ID}${query}`,
          body: { toolName: 'find_order' },
        }),
        toolParams
      ),
    write: orchestration.performUpdateWorkflowMcpTool,
  },
  'remove a tool': {
    call: () =>
      deleteTool(
        createMockRequest({
          method: 'DELETE',
          url: `${BASE}/${SERVER_ID}/tools/${TOOL_ID}${query}`,
        }),
        toolParams
      ),
    write: orchestration.performDeleteWorkflowMcpTool,
  },
}

describe('workflow MCP server write routes', () => {
  beforeEach(() => {
    resetDbChainMock()
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'member-1', name: 'Member', email: 'member@example.com' },
      session: { id: 'session-1' },
    })
    workspaceContextMockFns.mockLoadActiveWorkspaceApplicationContext.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'owner-1',
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('admin')
    queueTableRows(schemaMock.workflowMcpServer, [server])
  })

  it.each(Object.entries(handlers))(
    'refuses a workspace writer the request to %s',
    async (_name, { call, write }) => {
      workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')

      const response = await call()

      expect(response.status).toBe(403)
      expect(write).not.toHaveBeenCalled()
      expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
    }
  )

  it('conceals a server outside the workspace the request names', async () => {
    resetDbChainMock()
    queueTableRows(schemaMock.workflowMcpServer, [{ ...server, workspaceId: 'workspace-2' }])

    const response = await handlers['update a server'].call()

    expect(response.status).toBe(404)
    expect(orchestration.performUpdateWorkflowMcpServer).not.toHaveBeenCalled()
  })

  it('lets an admin rename a published tool, audited once', async () => {
    orchestration.performUpdateWorkflowMcpTool.mockResolvedValue({
      success: true,
      tool: { ...tool, toolName: 'find_order' },
      updatedFields: ['toolName'],
    })

    const response = await handlers['update a tool'].call()

    expect(response.status).toBe(200)
    expect((await response.json()).data.tool).toMatchObject({
      id: TOOL_ID,
      toolName: 'find_order',
      updatedAt: '2026-01-02T00:00:00.000Z',
    })
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledOnce()
  })
})
