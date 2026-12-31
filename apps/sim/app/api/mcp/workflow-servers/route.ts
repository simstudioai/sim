import { db } from '@sim/db'
import { workflowMcpServer, workflowMcpTool } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { NextRequest } from 'next/server'
import { createWorkflowMcpServerContract } from '@/lib/api/contracts/workflow-mcp-servers'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { mcpServerOperations } from '@/lib/mcp/application/operations'
import { createWorkflowMcpDeploymentServer } from '@/lib/mcp/application/workflow-deployments'
import { withMcpAuth } from '@/lib/mcp/middleware'
import { createMcpErrorResponse, createMcpSuccessResponse } from '@/lib/mcp/utils'
import { toWorkflowMcpServerResponse } from '@/app/api/mcp/workflow-servers/presenters'

const logger = createLogger('WorkflowMcpServersAPI')

export const dynamic = 'force-dynamic'

/**
 * GET - List all workflow MCP servers for the workspace
 */
export const GET = withRouteHandler(
  withMcpAuth(
    'read',
    'deploy.mcp'
  )(async (_request: NextRequest, { workspaceId, requestId }) => {
    try {
      logger.info(`Listing workflow MCP servers for workspace ${workspaceId}`, { requestId })

      const servers = await db
        .select({
          id: workflowMcpServer.id,
          workspaceId: workflowMcpServer.workspaceId,
          createdBy: workflowMcpServer.createdBy,
          name: workflowMcpServer.name,
          description: workflowMcpServer.description,
          isPublic: workflowMcpServer.isPublic,
          createdAt: workflowMcpServer.createdAt,
          updatedAt: workflowMcpServer.updatedAt,
          toolCount: sql<number>`(
            SELECT COUNT(*)::int
            FROM "workflow_mcp_tool"
            WHERE "workflow_mcp_tool"."server_id" = "workflow_mcp_server"."id"
              AND "workflow_mcp_tool"."archived_at" IS NULL
          )`.as('tool_count'),
        })
        .from(workflowMcpServer)
        .where(
          and(eq(workflowMcpServer.workspaceId, workspaceId), isNull(workflowMcpServer.deletedAt))
        )

      const serverIds = servers.map((s) => s.id)
      const tools =
        serverIds.length > 0
          ? await db
              .select({
                serverId: workflowMcpTool.serverId,
                toolName: workflowMcpTool.toolName,
              })
              .from(workflowMcpTool)
              .where(
                and(
                  inArray(workflowMcpTool.serverId, serverIds),
                  isNull(workflowMcpTool.archivedAt)
                )
              )
          : []

      const toolNamesByServer: Record<string, string[]> = {}
      for (const tool of tools) {
        if (!toolNamesByServer[tool.serverId]) {
          toolNamesByServer[tool.serverId] = []
        }
        toolNamesByServer[tool.serverId].push(tool.toolName)
      }

      const serversWithToolNames = servers.map((server) => ({
        ...server,
        toolNames: toolNamesByServer[server.id] || [],
      }))

      logger.info(`Listed ${servers.length} workflow MCP servers for workspace ${workspaceId}`, {
        requestId,
      })
      return createMcpSuccessResponse({ servers: serversWithToolNames })
    } catch (error) {
      logger.error('Error listing workflow MCP servers:', error, { requestId })
      return createMcpErrorResponse(toError(error), 'Failed to list workflow MCP servers', 500)
    }
  })
)

/**
 * POST - Create a new workflow MCP server. Authorization (workspace admin and
 * the `deploy.mcp` capability) and audit belong to the use case the v2 API and
 * the Assistant call as well.
 */
export const POST = defineInternalJsonRoute({
  contract: createWorkflowMcpServerContract,
  auth: internalSessionAuth,
  operation: mcpServerOperations.createWorkflowDeploymentServer,
  rateLimit: internalRateLimits.none({
    reason:
      'Authenticated workspace UI MCP server management retains its existing admission policy.',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => ({
    workspaceId: body.workspaceId,
    name: body.name,
    description: body.description,
    isPublic: body.isPublic,
    workflowIds: body.workflowIds,
  }),
  useCase: createWorkflowMcpDeploymentServer,
  present: ({ server, addedTools }) => ({
    success: true as const,
    data: { server: toWorkflowMcpServerResponse(server), addedTools },
  }),
})
