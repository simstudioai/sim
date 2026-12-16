import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { recordProjectedUseCaseAuditEntries } from '@/lib/core/application'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'

interface ApiKeyCall {
  principal: Principal
  organizationId: string
  operation: OrganizationOperation
  /** The tool called, as Search MCP names it. */
  tool: string
  request?: OrchestrationRequestContext
}

/**
 * Runs one Search or Assistant call, recording it in the audit log when a personal API key made it.
 * The key is authorized first, so a refused call leaves no entry, and an admitted one leaves exactly
 * one however it ends and however many searches it runs. The entry names the person, the key and the
 * kind of call, never what was asked. It is written without being awaited, as every use case's entry
 * is: a write that fails is logged and the caller still gets the answer.
 */
export async function withApiKeyCallAudit<R>(call: ApiKeyCall, run: () => Promise<R>): Promise<R> {
  const { principal, organizationId, operation, tool, request } = call
  if (principal.kind !== 'personal_api_key') return run()
  await authorizeOrganizationOperation(principal, operation, { organizationId })
  let status: 'succeeded' | 'failed' = 'failed'
  try {
    const result = await run()
    status = 'succeeded'
    return result
  } finally {
    const kind = operation.personalApiKeyScopes?.includes('assistant:use') ? 'assistant' : 'search'
    recordProjectedUseCaseAuditEntries(
      operation,
      undefined,
      principal,
      request,
      [
        {
          action: AuditAction.SEARCH_API_CALLED,
          resourceType: AuditResourceType.ORGANIZATION,
          resourceId: organizationId,
          description: `Called ${kind === 'assistant' ? 'the Assistant' : 'Search'} with API key "${principal.keyName ?? principal.keyId}"`,
          metadata: { kind, tool, keyId: principal.keyId, keyName: principal.keyName, status },
        },
      ],
      organizationId
    )
  }
}
