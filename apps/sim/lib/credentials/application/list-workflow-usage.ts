import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineAuthorizedCredentialUseCase } from '@/lib/credentials/application/authorized-credential-use-case'
import { resolveCredentialApplicationContext } from '@/lib/credentials/application/context'
import { credentialOperations } from '@/lib/credentials/application/operations'
import { listDeployedWorkflowsUsingCredential } from '@/lib/credentials/workflow-usage'

export interface ListCredentialWorkflowUsageInput {
  credentialId: string
  /** The workspace whose workflows are searched; a credential outside it reads as not found. */
  workspaceId: string
  limit: number
}

/**
 * Lists the deployed workflows in a workspace that would stop working if the credential were
 * disconnected. Authorized exactly like the disconnect itself (credential admin, or a workspace
 * admin), since it exists to warn the person about to disconnect.
 *
 * Secrets are refused: they are referenced by name, not credential id, and their deletion does
 * not clear workflow references, so an id scan would always answer "none".
 */
export const listCredentialWorkflowUsageUseCase = defineAuthorizedCredentialUseCase({
  operation: credentialOperations.listWorkflowUsage,
  resolveContext: ({ input }: { input: ListCredentialWorkflowUsageInput }) =>
    resolveCredentialApplicationContext({
      credentialId: input.credentialId,
      assertedWorkspaceId: input.workspaceId,
    }),
  async execute({ input, context }) {
    const { credential } = context
    // Matches deleteCredentialRecord, which conceals a managed connection the same way.
    if (credential.type === 'managed_oauth') {
      throw new OrchestrationError('not_found', 'Credential not found')
    }
    if (credential.type === 'env_workspace' || credential.type === 'env_personal') {
      throw new OrchestrationError('validation', 'Secrets are not referenced by credential ID')
    }
    return listDeployedWorkflowsUsingCredential({
      workspaceId: context.workspaceId,
      credentialId: credential.id,
      legacyAccountId: credential.type === 'oauth' ? credential.accountId : null,
      limit: input.limit,
    })
  },
})
