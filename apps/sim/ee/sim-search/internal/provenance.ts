import type { ExecutorOrganizationDelegatedPrincipal } from '@sim/auth/principal'
import { isPlainRecord } from '@sim/utils/object'
import { AuthType } from '@/lib/auth/hybrid'
import type { InternalToolOperationCall } from '@/lib/internal/tool-operations/types'
import { finalizeKnowledgeRegistryResponse } from '@/lib/knowledge/api/secret-provenance'
import { prepareKnowledgeModelInputProvenance } from '@/lib/knowledge/model-input-provenance'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/**
 * Runs a tool and returns its result for the model: the run's secrets in `modelInput` are imported
 * from the executor's private provenance and projected out of the result, and the result's
 * provenance travels back to the executor beside the body.
 */
export async function respondWithResultProvenance(
  {
    principal,
    operation,
  }: { principal: ExecutorOrganizationDelegatedPrincipal; operation: InternalToolOperationCall },
  modelInput: unknown,
  run: (registry: ResolvedSecretTraceRegistry) => Promise<unknown>
): Promise<Response> {
  const owner = {
    userId: principal.subjectUserId,
    workspaceId: principal.resourceScope.workspaceId,
  }
  const prepared = await prepareKnowledgeModelInputProvenance({
    headers: operation.headers,
    payload: operation.input,
    isInternalRequest: true,
    ...owner,
    modelInput,
  })
  if (!prepared.success)
    return Response.json({ error: prepared.error }, { status: prepared.status })
  const registry = prepared.registry ?? new ResolvedSecretTraceRegistry([], owner)
  const projected = projectResolvedSecretModelContent(await run(registry), registry)
  if (!projected.safe || !isPlainRecord(projected.value))
    throw new Error('Organization Search result could not be projected for its secrets')
  const body = projected.value
  const { bodyFields, headers } = finalizeKnowledgeRegistryResponse({
    headers: operation.headers,
    authType: AuthType.INTERNAL_JWT,
    body,
    registry,
  })
  return Response.json({ ...body, ...bodyFields }, { headers })
}
