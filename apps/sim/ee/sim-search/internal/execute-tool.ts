import { createLogger } from '@sim/logger'
import { isPlainRecord } from '@sim/utils/object'
import { z } from 'zod'
import { orchestrationFailureResponse } from '@/lib/api/server/orchestration-response'
import { trackSearchRequest } from '@/lib/billing/search-requests/track'
import { SEARCH_TOOL_REQUEST_TYPES } from '@/lib/billing/search-requests/types'
import { classifyFailure } from '@/lib/core/errors/failure-log'
import { RESOLVED_SECRET_PROVENANCE_FIELD } from '@/lib/execution/private-tool-metadata'
import {
  ORGANIZATION_TOOL_CATALOG,
  organizationToolNameForId,
} from '@/lib/internal/organization-search/catalog'
import { createExecutorOrganizationPrincipal } from '@/lib/internal/principals/executor'
import { ORGANIZATION_SEARCH_PERSONS } from '@/lib/internal/principals/run-person'
import {
  classifyInternalToolIdentityFault,
  internalToolIdentityFaultMessage,
  internalToolIdentityFaultStatus,
} from '@/lib/internal/tool-operations/identity-faults'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { KNOWLEDGE_DELEGATION_AUDIENCE } from '@/lib/knowledge/application/authorization'
import { LiveReadError } from '@/lib/knowledge/live/read-error'
import { withSearchDiagnosticScope } from '@/lib/knowledge/search/diagnostics'
import { ORGANIZATION_TOOLS } from '@/ee/sim-search/application/organization-tool-registry'
import { respondWithResultProvenance } from '@/ee/sim-search/internal/provenance'

const logger = createLogger('OrganizationSearchToolExecution')
const FAILURE_MESSAGE = 'Unable to complete this Organization Search operation'

function failureResponse(toolId: string, error: unknown): Response {
  const identityFault = classifyInternalToolIdentityFault(error)
  if (identityFault)
    return Response.json(
      { error: internalToolIdentityFaultMessage(identityFault) },
      { status: internalToolIdentityFaultStatus(identityFault) }
    )
  if (error instanceof LiveReadError) {
    // A provider refusing on the file's own settings (a Drive owner blocking downloads) is not
    // Sim failing, so it answers 424 rather than a 5xx the tool layer would log as Sim's fault.
    const status = error.retryable
      ? 503
      : classifyFailure(error) === 'third_party_client'
        ? 424
        : 502
    return Response.json({ error: error.message }, { status })
  }
  const classified = orchestrationFailureResponse(error, FAILURE_MESSAGE)
  if (classified) return classified
  logger.error('Organization Search tool failed', { toolId, error })
  return Response.json({ error: FAILURE_MESSAGE }, { status: 500 })
}

/**
 * Names every invalid field of a refused call by its path, such as `nativeQueries[0].provider`, so
 * the model that wrote the call can correct all of them at once.
 */
function validationMessage(error: z.ZodError): string {
  const problems = error.issues.map(({ path, message }) =>
    path.length ? `${z.core.toDotPath(path)}: ${message}` : message
  )
  return `Validation error: ${problems.join('; ')}`
}

/**
 * Runs an Organization Search block tool as the workflow run's person, through the same
 * `ORGANIZATION_TOOLS` execution as the Search MCP tool of the same name. A run without a person,
 * or in an organization without Search, fails before any read.
 */
export const executeOrganizationSearchTool: InternalToolOperationHandler = async (request) => {
  const { toolId, signal } = request
  signal?.throwIfAborted()
  const name = organizationToolNameForId(toolId)
  if (!name)
    return Response.json(
      { error: `Unsupported Organization Search tool: ${toolId}` },
      { status: 500 }
    )
  try {
    const principal = await createExecutorOrganizationPrincipal({
      context: request.context,
      audience: KNOWLEDGE_DELEGATION_AUDIENCE,
      accepts: ORGANIZATION_SEARCH_PERSONS,
    })
    signal?.throwIfAborted()
    await requireOrganizationSearchAvailable(principal.organizationId)
    const raw = isPlainRecord(request.input) ? request.input : {}
    const { [RESOLVED_SECRET_PROVENANCE_FIELD]: _provenance, ...fields } = raw
    const call = ORGANIZATION_TOOLS[name].prepare(fields)
    if (call.error) return Response.json({ error: validationMessage(call.error) }, { status: 400 })
    const { input } = call
    // Every argument a run's secret could fill is projected out of what the tool returns.
    const modelInput = isPlainRecord(input)
      ? ORGANIZATION_TOOL_CATALOG[name].modelInputPaths.map((path) => input[path]).filter(Boolean)
      : []
    const run = () =>
      withSearchDiagnosticScope(
        {
          organizationId: principal.organizationId,
          workspaceId: principal.resourceScope.workspaceId,
          workflowId: principal.resourceScope.workflowId,
          executionId: principal.resourceScope.executionId,
        },
        () =>
          respondWithResultProvenance(
            { principal, operation: request },
            modelInput.length ? modelInput : undefined,
            (registry) =>
              call.run(
                {
                  principal,
                  organizationId: principal.organizationId,
                  registry,
                  signal: signal ?? new AbortController().signal,
                  request: { headers: request.headers },
                  surface: 'workflow',
                },
                (result) => result
              )
          )
      )
    /** An Assistant's own tool call belongs to the answer it is writing. */
    if (request.context.copilotToolExecution && request.context.requestMode === 'assistant')
      return await run()
    return await trackSearchRequest(
      {
        principal,
        organizationId: principal.organizationId,
        type: SEARCH_TOOL_REQUEST_TYPES[name],
        surface: 'workflow',
        executionId: principal.resourceScope.executionId,
        signal,
      },
      run,
      (response) => !response.ok
    )
  } catch (error) {
    signal?.throwIfAborted()
    return failureResponse(toolId, error)
  }
}
