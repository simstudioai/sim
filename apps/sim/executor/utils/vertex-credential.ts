import { createLogger } from '@sim/logger'
import { canUseCredential, getCredentialActorContext } from '@/lib/credentials/access'
import { getServiceAccountToken } from '@/lib/oauth/credential-service'
import { recordCredentialAccess } from '@/lib/oauth/token-resolution'
import { resolveToolCallAuditAttribution } from '@/lib/tool-execution/audit-attribution'
import type { ExecutorDelegationOrigin } from '@/executor/types'
import { resolveExecutorCredentialToken } from '@/executor/utils/credential-token'

const logger = createLogger('VertexCredential')

export interface ResolveVertexCredentialParams {
  credentialId: string
  actingUserId: string | undefined
  /** Workspace of the executing workflow. The credential must belong to it. */
  workspaceId: string | null | undefined
  /** Pins the token request to this workflow's workspace. */
  workflowId?: string
  executionId?: string
  /** What started the run, named by the audit trail over `actingUserId`. */
  executorDelegationOrigin?: ExecutorDelegationOrigin
  callerLabel?: string
}

/**
 * Resolves a Vertex AI OAuth credential to an access token.
 * Shared across agent, evaluator, and router handlers. Enforces the same two
 * predicates as `authorizeCredentialUseForAuth`: the executing user must be a member
 * (or derived workspace admin) of the credential, and the credential must belong
 * to the workspace the workflow is executing in.
 */
export async function resolveVertexCredential({
  credentialId,
  actingUserId,
  workspaceId,
  workflowId,
  executionId,
  executorDelegationOrigin,
  callerLabel = 'vertex',
}: ResolveVertexCredentialParams): Promise<string> {
  const requestId = `${callerLabel}-${Date.now()}`

  logger.info(`Resolving Vertex AI credential: ${credentialId}`, { requestId })

  if (!actingUserId) {
    throw new Error('Vertex AI credential use requires an authenticated user')
  }

  const access = await getCredentialActorContext(credentialId, actingUserId)
  const cred = access.credential
  if (!cred) {
    throw new Error(`Vertex AI credential not found: ${credentialId}`)
  }
  if (workspaceId && cred.workspaceId !== workspaceId) {
    logger.warn('Vertex AI credential belongs to a different workspace', {
      requestId,
      credentialId,
      executingWorkspaceId: workspaceId,
    })
    throw new Error('Credential is not accessible from this workflow workspace')
  }
  if (!canUseCredential(access)) {
    throw new Error('Not authorized to use this Vertex AI credential')
  }

  if (cred.type === 'service_account') {
    const accessToken = await getServiceAccountToken(
      cred.id,
      ['https://www.googleapis.com/auth/cloud-platform'],
      undefined,
      { service: 'vertex-ai' }
    )
    recordCredentialAccess({
      actorId: actingUserId,
      attribution: resolveToolCallAuditAttribution({ executorDelegationOrigin }),
      workspaceId: cred.workspaceId,
      resourceId: cred.id,
      providerId: cred.providerId,
      credentialType: 'service_account',
      workflowId,
      executionId,
    })
    logger.info('Successfully resolved Vertex AI service account credential', { requestId })
    return accessToken
  }

  if (cred.type !== 'oauth' || !cred.accountId) {
    throw new Error(`Vertex AI credential is not a valid OAuth credential: ${credentialId}`)
  }

  const { accessToken } = await resolveExecutorCredentialToken({
    requestId,
    credentialId,
    userId: actingUserId,
    workflowId,
    executionId,
    toolLabel: 'Vertex AI',
    auditContext: { executorDelegationOrigin },
  })

  if (!accessToken) {
    throw new Error('Failed to get Vertex AI access token')
  }

  logger.info('Successfully resolved Vertex AI credential', { requestId })
  return accessToken
}
