import { db } from '@sim/db'
import { workflowMcpServer, workflowMcpTool } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { and, eq, isNull } from 'drizzle-orm'
import type { NextRequest } from 'next/server'
import {
  deleteWorkflowMcpToolContract,
  updateWorkflowMcpToolContract,
  workflowMcpToolParamsSchema,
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
  undeployWorkflowMcpToolById,
  updateWorkflowMcpDeploymentTool,
} from '@/lib/mcp/application/workflow-deployments'
import { withMcpAuth } from '@/lib/mcp/middleware'
import { createMcpErrorResponse, createMcpSuccessResponse } from '@/lib/mcp/utils'
import { toWorkflowMcpToolResponse } from '@/app/api/mcp/workflow-servers/presenters'

const logger = createLogger('WorkflowMcpToolAPI')

export const dynamic = 'force-dynamic'

interface RouteParams {
  id: string
  toolId: string
}

/**
 * GET - Get a specific tool
 */
export const GET = withRouteHandler(
  withMcpAuth<RouteParams>(
    'read',
    'deploy.mcp'
  )(async (_request: NextRequest, { workspaceId, requestId }, { params }) => {
    try {
      const { id: serverId, toolId } = workflowMcpToolParamsSchema.parse(await params)

      logger.info(`Getting tool ${toolId} from server ${serverId}`, { requestId })

      const [server] = await db
        .select({ id: workflowMcpServer.id })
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

      const [tool] = await db
        .select()
        .from(workflowMcpTool)
        .where(
          and(
            eq(workflowMcpTool.id, toolId),
            eq(workflowMcpTool.serverId, serverId),
            isNull(workflowMcpTool.archivedAt)
          )
        )
        .limit(1)

      if (!tool) {
        return createMcpErrorResponse(new Error('Tool not found'), 'Tool not found', 404)
      }

      return createMcpSuccessResponse({ tool })
    } catch (error) {
      logger.error('Error getting tool:', error, { requestId })
      return createMcpErrorResponse(toError(error), 'Failed to get tool', 500)
    }
  })
)

const rateLimit = internalRateLimits.none({
  reason: 'Authenticated workspace UI MCP tool management retains its existing admission policy.',
})

/**
 * PATCH - Update a tool's configuration. Authorization (workspace admin and the
 * `deploy.mcp` capability) and audit belong to the use case.
 */
export const PATCH = defineInternalJsonRoute({
  contract: updateWorkflowMcpToolContract,
  auth: internalSessionAuth,
  operation: mcpServerOperations.updateWorkflowDeploymentTool,
  rateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query, body }) => ({
    serverId: params.id,
    toolId: params.toolId,
    assertedWorkspaceId: query.workspaceId,
    toolName: body.toolName,
    toolDescription: body.toolDescription,
    parameterDescriptionOverrides: body.parameterDescriptionOverrides,
    parameterSchema: body.parameterSchema,
  }),
  useCase: updateWorkflowMcpDeploymentTool,
  present: ({ tool }) => ({
    success: true as const,
    data: { tool: toWorkflowMcpToolResponse(tool) },
  }),
})

/**
 * DELETE - Remove a tool from an MCP server
 */
export const DELETE = defineInternalJsonRoute({
  contract: deleteWorkflowMcpToolContract,
  auth: internalSessionAuth,
  operation: mcpServerOperations.undeployWorkflowTool,
  rateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({
    serverId: params.id,
    toolId: params.toolId,
    assertedWorkspaceId: query.workspaceId,
  }),
  useCase: undeployWorkflowMcpToolById,
  present: ({ tool }) => ({
    success: true as const,
    data: { message: `Tool ${tool.id} deleted successfully` },
  }),
})
