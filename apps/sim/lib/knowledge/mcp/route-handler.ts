import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import type { NextRequest } from 'next/server'
import { organizationKnowledgeMcpContract } from '@/lib/api/contracts/knowledge/mcp'
import { parseRequest } from '@/lib/api/server'
import {
  MCP_PARSE_ERROR_RESPONSES,
  mcpCredentialAuth,
  mcpMethodNotAllowed,
  serveStatelessMcp,
} from '@/lib/api/server/routes/mcp-server-route'
import { admitV2Request, v2RateLimits } from '@/lib/api/server/routes/v2-json-route'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { readSearchIndex } from '@/lib/knowledge/application/sim-search'
import { withSearchMcpAuthChallenge } from '@/lib/knowledge/mcp/oauth-metadata'
import { createKnowledgeMcpServer } from '@/lib/knowledge/mcp/server'
import { repairToolCallMessage, toolCallInputIssues } from '@/lib/knowledge/mcp/tool-arguments'
import { getSearchMcpUrl } from '@/lib/knowledge/mcp/urls'
import { canLookUpPeople } from '@/lib/people/directory-lookup'
import { isMyActivityEnabled } from '@/lib/sim-search/live/activity'
import { v2CaughtOrchestrationError, v2Error } from '@/app/api/v2/lib/response'

const logger = createLogger('KnowledgeMcp')

/**
 * Whether this message needs search_people registered. A call to it is authorized by its own use
 * cases, so only a tools/list asks whether the caller may browse People, and other messages skip it.
 */
async function offersSearchPeople(
  message: Record<string, unknown>,
  principal: Principal,
  organizationId: string
) {
  if (message.method === 'tools/call')
    return isRecordLike(message.params) && message.params.name === 'search_people'
  return message.method === 'tools/list' && canLookUpPeople(principal, organizationId)
}

function mcpAuth(resource: string) {
  return mcpCredentialAuth({ resource, allowUnboundApiTokens: true })
}

/**
 * Whether this message needs list_my_activity registered: a call to it, which its use case
 * authorizes, or a tools/list while the feature is on for this organization.
 */
async function offersListMyActivity(message: Record<string, unknown>, organizationId: string) {
  if (message.method === 'tools/call')
    return isRecordLike(message.params) && message.params.name === 'list_my_activity'
  return message.method === 'tools/list' && isMyActivityEnabled(organizationId)
}

export function createKnowledgeMcpHandlers() {
  /** JSON-RPC is a protocol boundary; SDK dispatch calls the same authorized knowledge use cases. */
  const handler = withRouteHandler(
    async (request: NextRequest, context: { params: Promise<{ organizationId: string }> }) => {
      const params = await context.params
      const resource = getSearchMcpUrl(params.organizationId)
      const admission = await admitV2Request(
        request,
        knowledgeOperations.readSearchIndex,
        mcpAuth(resource),
        v2RateLimits.publicApi
      )
      if (!admission.success) return withSearchMcpAuthChallenge(admission.response, resource)
      const origin = request.headers.get('origin')
      if (origin && origin !== new URL(getBaseUrl()).origin) {
        return v2Error('FORBIDDEN', 'Origin is not allowed')
      }
      try {
        const parsed = await parseRequest(organizationKnowledgeMcpContract, request, context, {
          ...MCP_PARSE_ERROR_RESPONSES,
          maxBodyBytes: 64 * 1024,
        })
        if (!parsed.success) return parsed.response
        await readSearchIndex.execute({
          principal: admission.auth.principal,
          input: parsed.data.params,
          request,
        })
        const { organizationId } = parsed.data.params
        const { message, repairs } = repairToolCallMessage(parsed.data.body)
        if (repairs.length)
          logger.info('Knowledge MCP tool input repaired', { organizationId, repairs })
        const rejected = toolCallInputIssues(message)
        if (rejected)
          logger.warn('Knowledge MCP tool input rejected', { organizationId, ...rejected })
        const server = createKnowledgeMcpServer({
          request,
          auth: admission.auth,
          ...parsed.data.params,
          searchPeople: await offersSearchPeople(message, admission.auth.principal, organizationId),
          listMyActivity: await offersListMyActivity(message, organizationId),
        })
        return await serveStatelessMcp(server, request, message)
      } catch (error) {
        const response = v2CaughtOrchestrationError(error)
        if (response) return withSearchMcpAuthChallenge(response, resource)
        throw error
      }
    }
  )

  /** Stateless clients use POST only; authenticate unsupported methods before returning 405. */
  const unsupportedMethod = withRouteHandler(
    async (request: NextRequest, context: { params: Promise<{ organizationId: string }> }) => {
      const params = await context.params
      const resource = getSearchMcpUrl(params.organizationId)
      const admission = await admitV2Request(
        request,
        knowledgeOperations.readSearchIndex,
        mcpAuth(resource),
        v2RateLimits.publicApi
      )
      if (!admission.success) return withSearchMcpAuthChallenge(admission.response, resource)
      return mcpMethodNotAllowed()
    }
  )

  return { POST: handler, GET: unsupportedMethod, DELETE: unsupportedMethod }
}
