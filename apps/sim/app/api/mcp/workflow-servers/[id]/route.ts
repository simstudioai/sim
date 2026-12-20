import { db } from '@sim/db'
import { workflowMcpServer, workflowMcpTool } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { and, eq, isNull } from 'drizzle-orm'
import type { NextRequest } from 'next/server'
import {
  deleteWorkflowMcpServerContract,
  updateWorkflowMcpServerContract,
  workflowMcpServerParamsSchema,
} from '@/lib/api/contracts/workflow-mcp-servers'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { mcpServerOperations } from '@/lib/mcp/application/operations'
import {
  deleteWorkflowMcpDeploymentServer,
  updateWorkflowMcpDeploymentServer,
} from '@/lib/mcp/application/workflow-deployments'
import { withMcpAuth } from '@/lib/mcp/middleware'
import { createMcpErrorResponse, createMcpSuccessResponse } from '@/lib/mcp/utils'
import { toWorkflowMcpServerResponse } from '@/app/api/mcp/workflow-servers/presenters'

const logger = createLogger('WorkflowMcpServerAPI')

export const dynamic = 'force-dynamic'

interface RouteParams {
  id: string
}

/**
 * GET - Get a specific workflow MCP server with its tools
 */
export const GET = withRouteHandler(
  withMcpAuth<RouteParams>(
    'read',
    'deploy.mcp'
  )(async (_request: NextRequest, { workspaceId, requestId }, { params }) => {
    try {
      const { id: serverId } = workflowMcpServerParamsSchema.parse(await params)

      logger.info(`Getting workflow MCP server: ${serverId}`, { requestId })

      const [server] = await db
        .select({
          id: workflowMcpServer.id,
          workspaceId: workflowMcpServer.workspaceId,
          createdBy: workflowMcpServer.createdBy,
          name: workflowMcpServer.name,
          description: workflowMcpServer.description,
          isPublic: workflowMcpServer.isPublic,
          createdAt: workflowMcpServer.createdAt,
          updatedAt: workflowMcpServer.updatedAt,
        })
        .from(workflowMcpServer)
        .where(
          and(
            eq(workflowMcpServer.id, serverId),
            eq(workflowMcpServer.workspaceId, workspaceId),
            isNull(workflowMcpServer.deletedAt)
          )
        )
        .limit(1)

      if (!server) {
        return createMcpErrorResponse(new Error('Server not found'), 'Server not found', 404)
      }

      const tools = await db
        .select()
        .from(workflowMcpTool)
        .where(and(eq(workflowMcpTool.serverId, serverId), isNull(workflowMcpTool.archivedAt)))

      logger.info(`Found workflow MCP server: ${server.name} with ${tools.length} tools`, {
        requestId,
      })

      return createMcpSuccessResponse({ server, tools })
    } catch (error) {
      logger.error('Error getting workflow MCP server:', error, { requestId })
      return createMcpErrorResponse(toError(error), 'Failed to get workflow MCP server', 500)
    }
  })
)

const rateLimit = internalRateLimits.none({
  reason: 'Authenticated workspace UI MCP server management retains its existing admission policy.',
})

/**
 * PATCH - Update a workflow MCP server. Authorization (workspace admin and the
 * `deploy.mcp` capability) and audit belong to the use case the v2 API and the
 * Assistant call as well.
 */
export const PATCH = defineInternalJsonRoute({
  contract: updateWorkflowMcpServerContract,
  auth: internalSessionAuth,
  operation: mcpServerOperations.updateWorkflowDeploymentServer,
  rateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query, body }) => ({
    serverId: params.id,
    assertedWorkspaceId: query.workspaceId,
    name: body.name,
    description: body.description,
    isPublic: body.isPublic,
  }),
  useCase: updateWorkflowMcpDeploymentServer,
  present: ({ server }) => ({
    success: true as const,
    data: { server: toWorkflowMcpServerResponse(server) },
  }),
})

/**
 * DELETE - Delete a workflow MCP server and all its tools
 */
export const DELETE = defineInternalJsonRoute({
  contract: deleteWorkflowMcpServerContract,
  auth: internalSessionAuth,
  operation: mcpServerOperations.deleteWorkflowDeploymentServer,
  rateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({
    serverId: params.id,
    assertedWorkspaceId: query.workspaceId,
  }),
  useCase: deleteWorkflowMcpDeploymentServer,
  present: ({ server }) => ({
    success: true as const,
    data: { message: `Server ${server.id} deleted successfully` },
  }),
})
