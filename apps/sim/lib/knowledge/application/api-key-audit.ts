import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { recordProjectedUseCaseAuditEntries } from '@/lib/core/application'
import { authorizeOrganizationAttempt } from '@/lib/core/application/attempt-authorization'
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
 * Runs one Search or Assistant call, recording it in the audit log when a personal API key or an
 * OAuth app made it. The caller is authorized first, so a refused call leaves no entry and an
 * admitted one leaves exactly one, however it ends. The entry never holds what was asked.
 */
export async function withApiKeyCallAudit<R>(call: ApiKeyCall, run: () => Promise<R>): Promise<R> {
  const { principal, organizationId, operation, tool, request } = call
  if (principal.kind !== 'personal_api_key' && principal.kind !== 'oauth_access_token') return run()
  await authorizeOrganizationAttempt(principal, operation, { organizationId })
  let status: 'succeeded' | 'failed' = 'failed'
  try {
    const result = await run()
    status = 'succeeded'
    return result
  } finally {
    const credential =
      principal.kind === 'personal_api_key'
        ? {
            label: `API key "${principal.keyName ?? principal.keyId}"`,
            metadata: { keyId: principal.keyId, keyName: principal.keyName },
          }
        : {
            label: `OAuth app "${principal.clientName ?? principal.clientId}"`,
            metadata: { clientId: principal.clientId, clientName: principal.clientName },
          }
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
          description: `Called ${kind === 'assistant' ? 'the Assistant' : 'Search'} with ${credential.label}`,
          metadata: { kind, tool, ...credential.metadata, status },
        },
      ],
      organizationId
    )
  }
}
