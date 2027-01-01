import { createLogger } from '@sim/logger'
import { failureLogLevel } from '@/lib/core/errors/failure-log'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { createCopilotManagedOAuthPrincipal } from '@/lib/credentials/application/copilot-managed-oauth-delegation'
import { bindExecutorManagedOAuthDelegation } from '@/lib/credentials/application/managed-oauth-delegation'
import { authorizePersonalCredential } from '@/lib/credentials/application/personal-credentials'
import { executeCopilotCredentialUseCase } from '@/lib/mothership/application/execute-credential-use-case'
import { resolveCopilotOrganizationPersonalToken } from '@/lib/mothership/application/resolve-organization-personal-token'
import { projectAssistantConnectedAccountTool } from '@/lib/mothership/assistant/connected-account-tool'
import type { CopilotExecutionContext } from '@/lib/mothership/auth/application-delegation'
import { CALLER_FIXABLE_CREDENTIAL_REFUSALS } from '@/lib/oauth/credential-refusal'
import { CredentialRevokedError, OAUTH_CREDENTIAL_REVOKED } from '@/lib/oauth/credential-revoked'
import {
  type CredentialTokenPayload,
  resolveCredentialAccessToken,
} from '@/lib/oauth/token-resolution'
import {
  resolveToolCallAuditAttribution,
  type ToolCallAuditContext,
} from '@/lib/tool-execution/audit-attribution'
import type { ExecutorDelegationOrigin } from '@/executor/types'
import { getToolMetadata } from '@/tools/metadata'

const logger = createLogger('ExecutorCredentialToken')

export interface ResolveExecutorCredentialTokenParams {
  requestId: string
  credentialId: string
  userId?: string
  workflowId?: string
  executionId?: string
  /** Tool consuming the token; required by the managed-OAuth scope policy. */
  toolId?: string
  /** Display label for the thrown failure ("Failed to obtain credential for X: ..."). */
  toolLabel?: string
  scopes?: string[]
  impersonateEmail?: string
  /** Asserts the acting user alongside the credential lookup, mirroring the HTTP surface. */
  enforceCredentialAccess?: boolean
  /** Applies the direct-use rule (`canUseCredentialDirectly`): Chat's and the tool API's calls. */
  direct?: boolean
  /** Proves managed-credential delegations in-process when the run carries one. */
  executorDelegationOrigin?: ExecutorDelegationOrigin
  /**
   * The trusted Chat tool call this token is for, when there is no workflow
   * run: it proves the signed-in user's own Credential Group credential.
   */
  copilotExecutionContext?: CopilotExecutionContext
  /** The run or chat turn the token is for, which the audit trail names over `userId`. */
  auditContext?: ToolCallAuditContext
}

/**
 * Resolves a credential's access token in-process for server-side workflow
 * execution through the authorized application dispatch
 * (`resolveCredentialAccessToken`), so authorization, refresh, and audit run
 * identically to every other server surface.
 */
export async function resolveExecutorCredentialToken(
  params: ResolveExecutorCredentialTokenParams
): Promise<CredentialTokenPayload> {
  const {
    requestId,
    credentialId,
    userId,
    workflowId,
    toolId,
    executorDelegationOrigin,
    copilotExecutionContext,
  } = params

  if (copilotExecutionContext?.requestMode === 'assistant') {
    if (!userId || userId !== copilotExecutionContext.userId || executorDelegationOrigin) {
      throw new Error('Assistant credential use requires the authenticated person for this turn.')
    }
    const original = toolId ? getToolMetadata(toolId) : undefined
    const tool = original ? projectAssistantConnectedAccountTool(original) : undefined
    if (
      !tool?.oauth?.required ||
      (!copilotExecutionContext.workspaceId && !copilotExecutionContext.organizationId) ||
      params.impersonateEmail
    ) {
      throw new Error(
        'Assistant requires your own connected account and cannot impersonate another user.'
      )
    }
    if (copilotExecutionContext.organizationId) {
      return resolveCopilotOrganizationPersonalToken(copilotExecutionContext, {
        credentialId,
        expectedProviderId: tool.oauth.provider,
        requiredScopes: params.scopes ?? [],
        toolId: tool.id,
      })
    }
    if (!copilotExecutionContext.workspaceId)
      throw new Error('Workspace credential scope is required')
    await executeCopilotCredentialUseCase(copilotExecutionContext, authorizePersonalCredential, {
      workspaceId: copilotExecutionContext.workspaceId,
      credentialId,
      expectedProviderId: tool.oauth.provider,
    })
  }

  if (executorDelegationOrigin && !executorDelegationOrigin.currentWorkflow) {
    throw new Error('Managed credential delegation is missing current workflow authority')
  }

  /**
   * A Chat proof needs the per-call id the delegation is minted under; a
   * context that lacks it is not a Chat tool call and leaves managed
   * credentials unproven, so the resolver answers with its own refusal.
   */
  const resolveManagedPrincipal = executorDelegationOrigin
    ? (managedCredentialId: string) =>
        bindExecutorManagedOAuthDelegation(executorDelegationOrigin, managedCredentialId)
    : copilotExecutionContext?.copilotToolExecution && copilotExecutionContext.toolCallId
      ? async (managedCredentialId: string) =>
          createCopilotManagedOAuthPrincipal(copilotExecutionContext, managedCredentialId)
      : undefined

  const result = await resolveCredentialAccessToken({
    requestId,
    credentialId,
    workflowId,
    executionId: params.executionId,
    toolId,
    assistantConnectedAccount: copilotExecutionContext?.requestMode === 'assistant',
    scopes: params.scopes,
    impersonateEmail: params.impersonateEmail,
    callerUserId: userId && params.enforceCredentialAccess ? userId : undefined,
    direct: params.direct,
    userId,
    auditAttribution: params.auditContext && resolveToolCallAuditAttribution(params.auditContext),
    resolveManagedPrincipal,
  })

  if (!result.ok) {
    const message = `Failed to obtain credential for ${params.toolLabel ?? credentialId}: ${result.error}`
    // The resolver already logged the revocation once, at WARN, where it was classified.
    if (result.code === OAUTH_CREDENTIAL_REVOKED) {
      throw new CredentialRevokedError(message)
    }
    // An uncoded 403 is the caller not being a member of the credential, which only its admin can
    // change, and a caller-fixable code is the selection or an admin's policy refusing it. Any other
    // code (a missing managed-credential delegation, say) is Sim's own context failing.
    const callerFixable = result.code
      ? CALLER_FIXABLE_CREDENTIAL_REFUSALS.has(result.code)
      : result.status === 403
    const failure = callerFixable ? new UserFailure(message) : new Error(message)
    logger[failureLogLevel(failure)]('Credential token resolution failed', {
      requestId,
      status: result.status,
      credentialId,
      code: result.code,
    })
    throw failure
  }

  return result.token
}
