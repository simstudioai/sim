import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { readMeetingReference } from '@/lib/meetings/live-reference'
import { resolveOwnedChatContext } from '@/lib/mothership/chat/application/context'
import { loadChatPolicy } from '@/lib/mothership/chat/policy'
import type {
  LiveReferencesRequest,
  LiveReferencesResponse,
} from '@/lib/mothership/generated/chat-policy'

export const LIVE_REFERENCES_AUDIENCE = 'sim:live-references'

interface Reader {
  userId: string
  organizationId: string
}

/** How each type of record is read as one person, or null once that person may not. */
const READERS: Readonly<Record<string, (reader: Reader, id: string) => Promise<string[] | null>>> =
  { meeting: readMeetingReference }

/**
 * What a chat is about, as its person may read it at this moment. The worker asks before every
 * model request and keeps nothing, so access that ends is gone from the next request. Only the
 * records the chat itself is marked with can be read through it.
 */
export const readLiveReferences = defineAuthorizedOrganizationUseCase({
  operation: defineOrganizationOperation({
    id: 'organization.chats.live_references.read',
    contentDelivery: 'none',
    minimumRole: 'member',
    capability: 'copilot.use',
    principalKinds: ['organization_delegated'],
    delegationAudience: LIVE_REFERENCES_AUDIENCE,
    delegatedServices: ['copilot'],
  }),
  async execute({
    principal,
    input,
    context,
  }: OrganizationUseCaseContext<
    LiveReferencesRequest & { organizationId: string }
  >): Promise<LiveReferencesResponse> {
    const chat = await resolveOwnedChatContext(principal, input.chatId)
    const delegated =
      principal.kind === 'organization_delegated' &&
      principal.serviceId === 'copilot' &&
      principal.resourceScope.chatId === chat.chatId &&
      chat.organizationId === context.organizationId
    const policy = delegated ? await loadChatPolicy(chat.chatId) : null
    if (!policy) throw new OrchestrationError('not_found', 'Chat not found')
    return {
      references: await Promise.all(
        input.references.map(async ({ type, id }) => {
          const named = policy.references.some((own) => own.type === type && own.id === id)
          const read = READERS[type]
          if (!named || !read)
            throw new OrchestrationError('forbidden', 'This chat is not about that record')
          return { type, id, content: await read(context, id) }
        })
      ),
    }
  },
})
