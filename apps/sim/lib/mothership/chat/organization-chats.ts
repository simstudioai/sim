import type { OrganizationDelegatedPrincipal, Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import type { MothershipChatScope } from '@/lib/api/contracts/mothership-chats'
import {
  authorizeOrganizationAttempt,
  withRefusalAudit,
} from '@/lib/core/application/attempt-authorization'
import {
  authorizeOrganizationOperation,
  type OrganizationMembershipContext,
} from '@/lib/core/application/organization-authorization'
import {
  defineOrganizationOperation,
  type OrganizationOperation,
} from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { publishChatStatusChanged } from '@/lib/mothership/chat-status'
import { conversations } from '@/lib/mothership/chat/kind'
import { listMothershipChats } from '@/lib/mothership/chat/list-mothership-chats'
import type { MeetingChatMark } from '@/lib/mothership/chat/policy'
import { MOTHERSHIP_CHAT_DEFAULT_MODEL } from '@/lib/mothership/constants'
import { isPlanModeEnabled } from '@/lib/mothership/feature-flags'
import { selectedMemorySpaceForNewChat } from '@/lib/mothership/memory/spaces'
import { ORGANIZATION_SECRETS_AUDIENCE } from '@/lib/organization-secrets/application/operations'
import { isCapabilityRefused } from '@/lib/permission-groups/capability-assertions'
import { getUserPermissionAccessForOrganization } from '@/lib/permission-groups/resolve.server'
import { canCreateOrganizationWorkspace } from '@/lib/workspaces/policy'

const organizationChatOperations = {
  subscribe: defineOrganizationOperation({
    id: 'organization.chats.subscribe',
    pageRead: true,
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'copilot.use',
  }),
  read: defineOrganizationOperation({
    id: 'organization.chats.read',
    pageRead: true,
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'copilot.use',
  }),
  list: defineOrganizationOperation({
    id: 'organization.chats.list',
    pageRead: true,
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'copilot.use',
  }),
  create: defineOrganizationOperation({
    id: 'organization.chats.create',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'copilot.use',
  }),
} as const

interface OrganizationChatInput {
  mode?: 'agent' | 'assistant' | 'plan'
  organizationId: string
}

export async function requireOrganizationBuildPermission(
  context: Pick<
    OrganizationMembershipContext,
    'organizationId' | 'userId' | 'role' | 'seatClass' | 'grants'
  >
) {
  const access = await getUserPermissionAccessForOrganization(
    context.organizationId,
    context.grants ? context.userId : null
  )
  if (
    !canCreateOrganizationWorkspace(context.role, context.seatClass, access.config) ||
    isCapabilityRefused('workspace.create', access)
  )
    throw new OrchestrationError(
      'forbidden',
      'Build requires permission to create organization workspaces'
    )
}

/** Authorizes a member's attempt on a chat in `input.mode`: Agent and Plan chats also need Build. */
async function authorizeChatModeAttempt(
  principal: Principal,
  operation: OrganizationOperation,
  input: OrganizationChatInput
) {
  const target = { workspaceId: null, organizationId: input.organizationId }
  const context = await withRefusalAudit({ principal, operation, target }, async () => {
    const membership = await authorizeOrganizationOperation(principal, operation, input)
    if (input.mode === 'agent' || input.mode === 'plan')
      await requireOrganizationBuildPermission(membership)
    return membership
  })
  if (input.mode === 'plan' && !(await isPlanModeEnabled(context.userId)))
    throw new OrchestrationError('not_found', 'Plan mode is unavailable')
  return context
}

/** Rechecks current membership before exposing a private organization conversation. */
export const authorizeOrganizationChat = {
  operation: organizationChatOperations.read,
  async execute({ principal, input }: { principal: Principal; input: OrganizationChatInput }) {
    return authorizeChatModeAttempt(principal, organizationChatOperations.read, input)
  },
}

/** Revalidates the organization surface's rollout and private-chat membership for live updates. */
export const authorizeOrganizationChatEvents = {
  operation: organizationChatOperations.subscribe,
  async execute({ principal, input }: { principal: Principal; input: OrganizationChatInput }) {
    const context = await authorizeOrganizationOperation(
      principal,
      organizationChatOperations.subscribe,
      input
    )
    return context
  },
}

export const listOrganizationChats = {
  operation: organizationChatOperations.list,
  async execute({
    principal,
    input,
  }: {
    principal: Principal
    input: OrganizationChatInput & { scope: MothershipChatScope; limit?: number }
  }) {
    const context = await authorizeOrganizationAttempt(
      principal,
      organizationChatOperations.list,
      input
    )
    return listMothershipChats(
      context.userId,
      { organizationId: context.organizationId },
      input.scope,
      input.limit
    )
  },
}

export const createOrganizationChat = {
  operation: organizationChatOperations.create,
  async execute({ principal, input }: { principal: Principal; input: OrganizationChatInput }) {
    const context = await authorizeChatModeAttempt(
      principal,
      organizationChatOperations.create,
      input
    )
    return createOrganizationChatRecord(context, input.mode ?? 'assistant')
  },
}

/** What binds a chat to something else for good; a marked chat is never among a person's own. */
type OrganizationChatMark = { meeting: MeetingChatMark }

/** Called after canonical membership and mode authorization by the operation that needs the chat. */
export async function createOrganizationChatRecord(
  context: { userId: string; organizationId: string },
  mode: 'agent' | 'assistant' | 'plan',
  mark?: OrganizationChatMark,
  tx?: DbTransaction
) {
  const [chat] = await (tx ?? db)
    .insert(copilotChats)
    .values({
      userId: context.userId,
      organizationId: context.organizationId,
      memorySpaceId: await selectedMemorySpaceForNewChat(
        context.userId,
        context.organizationId,
        undefined,
        tx
      ),
      type: mark ? 'meeting' : 'mothership',
      config: { conversationMode: mode, ...mark },
      model: MOTHERSHIP_CHAT_DEFAULT_MODEL,
      lastSeenAt: new Date(),
    })
    .returning({ id: copilotChats.id })
  if (!chat) throw new Error('Failed to create organization conversation')
  if (!mark) publishChatStatusChanged(context, { chatId: chat.id, type: 'created' })
  return chat
}

const organizationChatDelegationOperations = {
  /**
   * permission-group-exempt: Stopping existing work remains available after Copilot is disabled.
   */
  cancel: defineOrganizationOperation({
    id: 'organization.chats.cancel',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['session', 'organization_delegated'],
    capability: 'none',
    delegationAudience: 'sim:copilot-cancel',
    delegatedServices: ['copilot'],
  }),
  settings: defineOrganizationOperation({
    id: 'organization.chats.settings',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['organization_delegated'],
    capability: 'copilot.use',
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
  }),
  workspaces: defineOrganizationOperation({
    id: 'organization.chats.workspaces',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['organization_delegated'],
    capability: 'copilot.use',
    delegationAudience: 'sim:workspaces',
    delegatedServices: ['copilot'],
  }),
  knowledge: defineOrganizationOperation({
    id: 'organization.chats.knowledge',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['organization_delegated'],
    capability: 'copilot.use',
    delegationAudience: 'sim:knowledge',
    delegatedServices: ['copilot'],
  }),
  assistantActions: defineOrganizationOperation({
    id: 'organization.chats.assistant_actions',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['organization_delegated'],
    delegatedServices: ['copilot'],
    delegationAudience: 'sim:assistant-actions',
    capability: 'copilot.use',
  }),
  secrets: defineOrganizationOperation({
    id: 'organization.chats.secrets',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['organization_delegated'],
    capability: 'copilot.use',
    delegationAudience: ORGANIZATION_SECRETS_AUDIENCE,
    delegatedServices: ['copilot'],
  }),
  billing: defineOrganizationOperation({
    id: 'organization.chats.admit',
    contentDelivery: 'none',
    minimumRole: 'member',
    principalKinds: ['organization_delegated'],
    capability: 'copilot.use',
    delegationAudience: 'sim:copilot-billing',
    delegatedServices: ['copilot'],
  }),
} as const

/** Checks current membership for stopping an owned chat without requiring Copilot to remain enabled. */
export const authorizeOrganizationChatCancellation = {
  operation: organizationChatDelegationOperations.cancel,
  execute({ principal, input }: { principal: Principal; input: OrganizationChatInput }) {
    return authorizeOrganizationOperation(
      principal,
      organizationChatDelegationOperations.cancel,
      input
    )
  },
}

/** A trusted service may act only on the subject's persisted private organization chat. */
export const authorizeOrganizationChatDelegation = {
  async execute({
    principal,
    mode,
  }: {
    principal: OrganizationDelegatedPrincipal
    mode?: 'assistant' | 'agent' | 'plan'
  }) {
    if (principal.serviceId !== 'copilot')
      throw new OrchestrationError('forbidden', 'Invalid conversation delegation')
    const operation = Object.values(organizationChatDelegationOperations).find(
      (candidate) => candidate.delegationAudience === principal.audience
    )
    if (!operation) throw new OrchestrationError('forbidden', 'Invalid conversation delegation')
    const context = await authorizeOrganizationOperation(principal, operation, {
      organizationId: principal.organizationId,
    })
    const [chat] = await db
      .select({ id: copilotChats.id })
      .from(copilotChats)
      .where(
        and(
          eq(copilotChats.id, principal.resourceScope.chatId),
          eq(copilotChats.organizationId, context.organizationId),
          eq(copilotChats.userId, context.userId),
          conversations(),
          isNull(copilotChats.deletedAt)
        )
      )
      .limit(1)
    if (!chat) throw new OrchestrationError('not_found', 'Conversation not found')
    if (mode === 'agent' || mode === 'plan') await requireOrganizationBuildPermission(context)
    if (mode === 'plan' && !(await isPlanModeEnabled(context.userId)))
      throw new OrchestrationError('not_found', 'Plan mode is unavailable')
    return context
  },
}
