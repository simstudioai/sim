import type { DelegatedPrincipal, OrganizationDelegatedPrincipal } from '@sim/auth/principal'
import { defineWorkspaceOperation } from '@/lib/core/application'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import {
  COPILOT_APPLICATION_DELEGATION_TTL_MS,
  type CopilotExecutionContext,
  createCopilotChatPrincipal,
  createTrustedOrganizationCopilotPrincipal,
  requireTrustedCopilotExecutionContext,
  requireTrustedOrganizationCopilotContext,
} from '@/lib/mothership/auth/application-delegation'
import { defineAuthorizedChatUseCase } from '@/lib/mothership/chat/application/authorized-chat-use-case'
import { resolveOwnedChatContext } from '@/lib/mothership/chat/application/context'
import { refreshDocumentFor, type SourceRefreshStatus } from '@/lib/mothership/sources/refresh'

const REFRESH_SOURCE_AUDIENCE = 'sim:copilot-source-refresh'

const refreshSourceOperation = defineWorkspaceOperation({
  id: 'mothership.sources.refresh',
  contentDelivery: 'none',
  minimumRole: 'read',
  workspaceApiKey: 'deny',
  capability: 'copilot.use',
  principalKinds: ['delegated'],
  delegatedServices: ['copilot'],
})

/** Refreshes a document for the owner of a chat, with that person's own connected account. */
const refreshSourceForChat = defineAuthorizedChatUseCase({
  operation: refreshSourceOperation,
  organizationOperation: defineOrganizationOperation({
    id: refreshSourceOperation.id,
    contentDelivery: refreshSourceOperation.contentDelivery,
    minimumRole: 'member',
    capability: refreshSourceOperation.capability,
    principalKinds: ['organization_delegated'],
    delegationAudience: REFRESH_SOURCE_AUDIENCE,
    delegatedServices: ['copilot'],
  }),
  resolveContext: ({
    principal,
    input,
  }: {
    principal: DelegatedPrincipal | OrganizationDelegatedPrincipal
    input: { chatId: string; ref: string; signal?: AbortSignal }
  }) => resolveOwnedChatContext(principal, input.chatId),
  authorizationOptions: {
    delegation: {
      audience: REFRESH_SOURCE_AUDIENCE,
      isWithinScope: (principal, context) =>
        principal.serviceId === 'copilot' &&
        principal.workspaceId === context.workspaceId &&
        principal.resourceScope?.chatId === context.chatId,
    },
  },
  async execute({ context, input: { ref, signal } }): Promise<SourceRefreshStatus> {
    const organizationId = context.organizationId ?? context.workspaceOrganizationId
    return organizationId
      ? refreshDocumentFor({ userId: context.userId, organizationId }, ref, signal)
      : 'not_available'
  },
})

/** Runs a refresh for a turn. Who is asking, and where, come from the turn and never the model. */
export async function executeCopilotSourceRefresh(
  context: CopilotExecutionContext,
  ref: string,
  signal?: AbortSignal
): Promise<SourceRefreshStatus> {
  if (context.workspaceId) {
    const { userId, workspaceId, chatId, userIsActing } =
      requireTrustedCopilotExecutionContext(context)
    if (!chatId) return 'not_available'
    const principal = createCopilotChatPrincipal(
      { userId, workspaceId, chatId, userIsActing },
      REFRESH_SOURCE_AUDIENCE
    )
    return refreshSourceForChat.execute({ principal, input: { chatId, ref, signal } })
  }
  const trusted = requireTrustedOrganizationCopilotContext(context)
  const principal = createTrustedOrganizationCopilotPrincipal(
    { ...trusted, delegationId: trusted.toolCallId },
    { audience: REFRESH_SOURCE_AUDIENCE, ttlMs: COPILOT_APPLICATION_DELEGATION_TTL_MS }
  )
  return refreshSourceForChat.execute({ principal, input: { chatId: trusted.chatId, ref, signal } })
}
