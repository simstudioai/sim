import type { DelegatedPrincipal, OrganizationDelegatedPrincipal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { defineWorkspaceOperation } from '@/lib/core/application'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineAuthorizedChatUseCase } from '@/lib/mothership/chat/application/authorized-chat-use-case'
import { resolveOwnedChatContext } from '@/lib/mothership/chat/application/context'
import { isMemorySpacesEnabled } from '@/lib/mothership/feature-flags'
import type { MemoryScopeRequest } from '@/lib/mothership/generated/memory-scope'
import { requireOwnedMemorySpace } from '@/lib/mothership/memory/spaces'
import { resolveReaderTokens } from '@/lib/mothership/sources/reader-tokens'

const logger = createLogger('MemoryScope')

export const MEMORY_SCOPE_AUDIENCE = 'sim:copilot-memory'
export const readMemoryScopeOperation = defineWorkspaceOperation({
  id: 'mothership.memory.read_scope',
  contentDelivery: 'none',
  minimumRole: 'read',
  workspaceApiKey: 'deny',
  capability: 'copilot.use',
  principalKinds: ['delegated'],
  delegatedServices: ['copilot'],
})

/** Canonical, currently authorized ownership; never a model-selected graph namespace. */
export const readMemoryScope = defineAuthorizedChatUseCase({
  operation: readMemoryScopeOperation,
  organizationOperation: defineOrganizationOperation({
    id: readMemoryScopeOperation.id,
    contentDelivery: readMemoryScopeOperation.contentDelivery,
    minimumRole: 'member',
    capability: readMemoryScopeOperation.capability,
    principalKinds: ['organization_delegated'],
    delegationAudience: MEMORY_SCOPE_AUDIENCE,
    delegatedServices: ['copilot'],
  }),
  resolveContext: ({
    principal,
    input,
  }: {
    principal: DelegatedPrincipal | OrganizationDelegatedPrincipal
    input: MemoryScopeRequest
  }) => resolveOwnedChatContext(principal, input.chatId, { refuseStandIn: true }),
  authorizationOptions: {
    delegation: {
      audience: MEMORY_SCOPE_AUDIENCE,
      isWithinScope: (principal, context) =>
        principal.serviceId === 'copilot' &&
        principal.workspaceId === context.workspaceId &&
        principal.resourceScope?.chatId === context.chatId,
    },
  },
  async execute({ context }) {
    if (context.mode !== 'agent' && context.mode !== 'plan') {
      throw new OrchestrationError('forbidden', 'Private memory requires an interactive agent chat')
    }
    const enabled = await isMemorySpacesEnabled(context.userId)
    const organizationId = context.organizationId ?? context.workspaceOrganizationId ?? null
    if (enabled && context.memorySpaceId) {
      if (!organizationId) throw new OrchestrationError('not_found', 'Knowledge graph not found')
      await requireOwnedMemorySpace(
        { userId: context.userId, organizationId },
        context.memorySpaceId
      )
    }
    const workspaceId = context.workspaceId ?? null
    /**
     * Documents are an addition: what goes wrong with them leaves the turn its private memory.
     * They follow the organization's own setting, which `enabled`, Sim's own memory policy, is not.
     */
    const tokens = await resolveReaderTokens(context.userId, organizationId).catch(
      (error: unknown) => {
        logger.error('Document access could not be resolved', { error: getErrorMessage(error) })
        return undefined
      }
    )
    return {
      enabled,
      ...(context.memorySpaceId ? { spaceId: context.memorySpaceId } : {}),
      userId: context.userId,
      organizationId,
      workspaceId,
      ...(tokens && { access: { tokens } }),
    }
  },
})
