import { searchOrganizationChatsContract } from '@/lib/api/contracts/mothership-chats'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { searchOrganizationChats } from '@/lib/mothership/chat/search'

export const GET = defineInternalJsonRoute({
  contract: searchOrganizationChatsContract,
  auth: internalSessionAuth,
  operation: searchOrganizationChats.operation,
  rateLimit: internalRateLimits.user({ bucketName: 'chat-search' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    query: query.q,
    ...(query.cursor ? { cursor: query.cursor } : {}),
  }),
  useCase: searchOrganizationChats,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
