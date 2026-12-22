import type { ListMyChatHistoryInput } from '@/lib/api/contracts/mothership-assistant-tools'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  COPILOT_APPLICATION_DELEGATION_TTL_MS,
  type CopilotExecutionContext,
  createTrustedOrganizationCopilotPrincipal,
  requireTrustedOrganizationCopilotContext,
} from '@/lib/mothership/auth/application-delegation'
import { authorizeOrganizationChatDelegation } from '@/lib/mothership/chat/organization-chats'

/**
 * Lists the conversation owner's own questions for the organization Assistant. The person and
 * organization come from the trusted turn and the delegation is bound to the member's private
 * chat, so a model argument can never name another member's history.
 */
export async function executeCopilotChatHistoryRead(
  context: CopilotExecutionContext | undefined,
  input: ListMyChatHistoryInput
) {
  const trusted = requireTrustedOrganizationCopilotContext(context)
  if (context?.requestMode !== 'assistant')
    throw new OrchestrationError(
      'forbidden',
      'Chat history is available only in organization Assistant conversations'
    )
  const { listMyChatHistory } = await import('@/ee/sim-search/application/chat-history')
  const principal = createTrustedOrganizationCopilotPrincipal(
    { ...trusted, delegationId: trusted.toolCallId },
    {
      audience: listMyChatHistory.operation.delegationAudience,
      ttlMs: COPILOT_APPLICATION_DELEGATION_TTL_MS,
    }
  )
  await authorizeOrganizationChatDelegation.execute({ principal })
  return listMyChatHistory.execute({
    principal,
    input: { ...input, organizationId: trusted.organizationId },
  })
}
