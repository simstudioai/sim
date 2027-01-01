import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import type { NextRequest } from 'next/server'
import { updateMcpServerBodySchema } from '@/lib/api/contracts/mcp'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import {
  mcpBodyReadErrorResponse,
  readMcpJsonBodyWithLimit,
  withMcpAuth,
} from '@/lib/mcp/middleware'
import { performUpdateMcpServer } from '@/lib/mcp/orchestration'
import { projectInternalMcpServer } from '@/lib/mcp/projection'
import {
  createMcpErrorResponse,
  createMcpSuccessResponse,
  mcpOrchestrationStatus,
} from '@/lib/mcp/utils'

const logger = createLogger('McpServerAPI')

export const dynamic = 'force-dynamic'

/**
 * PATCH - Update an MCP server in the workspace (requires write or admin permission)
 */
export const PATCH = withRouteHandler(
  withMcpAuth<{ id: string }>(
    'write',
    'mcp_tools.use'
  )(
    async (
      request: NextRequest,
      { userId, userName, userEmail, personUserId, workspaceId, requestId, permission },
      { params }
    ) => {
      try {
        const { id: serverId } = await params

        const rawBody = await readMcpJsonBodyWithLimit(request)
        const parsedBody = updateMcpServerBodySchema.safeParse(rawBody)

        if (!parsedBody.success) {
          return createMcpErrorResponse(parsedBody.error, 'Invalid request format', 400)
        }

        const body = parsedBody.data

        logger.info(`Updating MCP server: ${serverId} in workspace: ${workspaceId}`, {
          requestId,
          userId,
          updates: Object.keys(body).filter((k) => k !== 'workspaceId'),
        })

        const result = await performUpdateMcpServer({
          workspaceId,
          userId,
          configuredBy: personUserId,
          actorName: userName,
          actorEmail: userEmail,
          serverId,
          allowDestinationChange: permission === 'admin',
          name: body.name,
          description: body.description,
          transport: body.transport,
          url: body.url,
          headers: body.headers,
          timeout: body.timeout,
          retries: body.retries,
          enabled: body.enabled,
          authType: body.authType,
          oauthClientId: body.oauthClientId || null,
          oauthClientIdProvided: body.oauthClientId !== undefined,
          oauthClientSecret: body.oauthClientSecret,
          oauthClientSecretProvided: body.oauthClientSecret !== undefined,
          request,
        })
        if (!result.success || !result.server) {
          return createMcpErrorResponse(
            new Error('Server not found or access denied'),
            result.error || 'Server not found',
            mcpOrchestrationStatus(result.errorCode)
          )
        }
        const updatedServer = result.server

        logger.info(`Successfully updated MCP server: ${serverId}`, { requestId })

        /**
         * The echoed row never carries header values: the caller just supplied
         * whatever it wanted stored, and the client refetches the list rather
         * than reading headers off this response.
         */
        return createMcpSuccessResponse({
          server: projectInternalMcpServer(updatedServer, { includeHeaderValues: false }),
        })
      } catch (error) {
        const bodyErrorResponse = mcpBodyReadErrorResponse(error, request)
        if (bodyErrorResponse) return bodyErrorResponse
        logger.error('Error updating MCP server:', error, { requestId })
        return createMcpErrorResponse(toError(error), 'Failed to update MCP server', 500)
      }
    }
  )
)
