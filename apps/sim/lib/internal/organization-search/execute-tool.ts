import { createLogger } from '@sim/logger'
import { isPlainRecord } from '@sim/utils/object'
import { orchestrationFailureResponse } from '@/lib/api/server/orchestration-response'
import { RESOLVED_SECRET_PROVENANCE_FIELD } from '@/lib/execution/private-tool-metadata'
import { listOrganizationActivity } from '@/lib/internal/organization-search/list-my-activity'
import { listOrganizationChatHistory } from '@/lib/internal/organization-search/list-my-chat-history'
import { readOrganizationDocument } from '@/lib/internal/organization-search/read-document'
import { searchOrganization } from '@/lib/internal/organization-search/search'
import { searchOrganizationPeople } from '@/lib/internal/organization-search/search-people'
import type { OrganizationSearchToolId } from '@/lib/internal/organization-search/tool-ids'
import type { OrganizationSearchToolHandler } from '@/lib/internal/organization-search/types'
import { createExecutorOrganizationPrincipal } from '@/lib/internal/principals/executor'
import {
  classifyInternalToolIdentityFault,
  internalToolIdentityFaultMessage,
  internalToolIdentityFaultStatus,
} from '@/lib/internal/tool-operations/identity-faults'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { KNOWLEDGE_DELEGATION_AUDIENCE } from '@/lib/knowledge/application/authorization'
import { LiveReadError } from '@/lib/sim-search/live/read-error'

const logger = createLogger('OrganizationSearchToolExecution')
const FAILURE_MESSAGE = 'Unable to complete this Organization Search operation'

const HANDLERS: Record<OrganizationSearchToolId, OrganizationSearchToolHandler> = {
  organization_search: searchOrganization,
  organization_read_document: readOrganizationDocument,
  organization_search_people: searchOrganizationPeople,
  organization_list_my_chat_history: listOrganizationChatHistory,
  organization_list_my_activity: listOrganizationActivity,
}

function failureResponse(toolId: string, error: unknown): Response {
  const identityFault = classifyInternalToolIdentityFault(error)
  if (identityFault)
    return Response.json(
      { error: internalToolIdentityFaultMessage(identityFault) },
      { status: internalToolIdentityFaultStatus(identityFault) }
    )
  if (error instanceof LiveReadError)
    return Response.json({ error: error.message }, { status: error.retryable ? 503 : 502 })
  const classified = orchestrationFailureResponse(error, FAILURE_MESSAGE)
  if (classified) return classified
  logger.error('Organization Search tool failed', { toolId, error })
  return Response.json({ error: FAILURE_MESSAGE }, { status: 500 })
}

/**
 * Runs an Organization Search block tool as the workflow run's person, through the same use cases
 * as the Search MCP tool of the same name, in an organization that has Search. A run without a
 * person fails before any read.
 */
export const executeOrganizationSearchTool: InternalToolOperationHandler = async (request) => {
  const { toolId, signal } = request
  signal?.throwIfAborted()
  // Own keys only, so a tool id such as `constructor` never reaches an inherited function.
  const handler = Object.hasOwn(HANDLERS, toolId)
    ? HANDLERS[toolId as OrganizationSearchToolId]
    : undefined
  if (!handler)
    return Response.json(
      { error: `Unsupported Organization Search tool: ${toolId}` },
      { status: 500 }
    )
  try {
    const principal = await createExecutorOrganizationPrincipal({
      context: request.context,
      audience: KNOWLEDGE_DELEGATION_AUDIENCE,
    })
    signal?.throwIfAborted()
    const raw = isPlainRecord(request.input) ? request.input : {}
    const { [RESOLVED_SECRET_PROVENANCE_FIELD]: _provenance, ...input } = raw
    await requireOrganizationSearchAvailable(principal.organizationId)
    signal?.throwIfAborted()
    return await handler({
      principal,
      input,
      operation: request,
      signal: signal ?? new AbortController().signal,
    })
  } catch (error) {
    signal?.throwIfAborted()
    return failureResponse(toolId, error)
  }
}
