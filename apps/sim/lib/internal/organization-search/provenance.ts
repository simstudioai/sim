import { AuthType } from '@/lib/auth/hybrid'
import type { OrganizationSearchToolCall } from '@/lib/internal/organization-search/types'
import { finalizeKnowledgeRegistryResponse } from '@/lib/knowledge/api/secret-provenance'
import { prepareKnowledgeModelInputProvenance } from '@/lib/knowledge/model-input-provenance'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/**
 * Runs a tool whose result carries source content: the run's secrets in `modelInput` are imported
 * from the executor's private provenance so the use case projects them out of what it returns, and
 * the result's provenance travels back to the executor beside the body.
 */
export async function respondWithResultProvenance(
  { principal, request }: OrganizationSearchToolCall,
  modelInput: unknown,
  run: (registry: ResolvedSecretTraceRegistry) => Promise<Record<string, unknown>>
): Promise<Response> {
  const owner = {
    userId: principal.subjectUserId,
    workspaceId: principal.resourceScope.workspaceId,
  }
  const prepared = await prepareKnowledgeModelInputProvenance({
    headers: request.headers,
    payload: request.input,
    isInternalRequest: true,
    ...owner,
    modelInput,
  })
  if (!prepared.success)
    return Response.json({ error: prepared.error }, { status: prepared.status })
  const registry = prepared.registry ?? new ResolvedSecretTraceRegistry([], owner)
  const body = await run(registry)
  const { bodyFields, headers } = finalizeKnowledgeRegistryResponse({
    headers: request.headers,
    authType: AuthType.INTERNAL_JWT,
    body,
    registry,
  })
  return Response.json({ ...body, ...bodyFields }, { headers })
}
