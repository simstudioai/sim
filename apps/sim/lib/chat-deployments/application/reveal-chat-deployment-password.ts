import { AuditAction, AuditResourceType } from '@sim/audit'
import { resolveActiveChatDeploymentApplicationContext } from '@/lib/chat-deployments/application/context'
import { chatDeploymentOperations } from '@/lib/chat-deployments/application/operations'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { decryptSecret } from '@/lib/core/security/encryption'

export interface RevealChatDeploymentPasswordInput {
  chatDeploymentId: string
}

/** The plaintext password of a password-gated chat deployment; every reveal is audited. */
export const revealChatDeploymentPassword = defineAuthorizedWorkspaceUseCase({
  operation: chatDeploymentOperations.revealPassword,
  resolveContext: ({ input }: { input: RevealChatDeploymentPasswordInput }) =>
    resolveActiveChatDeploymentApplicationContext({ chatDeploymentId: input.chatDeploymentId }),
  authorizationOptions: {},
  async execute({ context }) {
    const { authType, password } = context.chatDeployment
    // The caller already administers this chat, so saying it has no password reveals nothing;
    // a `not_found` would be rewritten into the concealed "not found or access denied".
    if (authType !== 'password' || !password) {
      throw new OrchestrationError('conflict', 'This chat does not have a password set')
    }
    const { decrypted } = await decryptSecret(password)
    return { password: decrypted }
  },
  projectAudit: ({ context }) => ({
    action: AuditAction.CHAT_PASSWORD_VIEWED,
    resourceType: AuditResourceType.CHAT,
    resourceId: context.chatDeploymentId,
    resourceName: context.chatDeployment.title,
    description: `Viewed the password for chat deployment "${context.chatDeployment.title}"`,
    metadata: {
      identifier: context.chatDeployment.identifier,
      workflowId: context.chatDeployment.workflowId,
    },
  }),
})
