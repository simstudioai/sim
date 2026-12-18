import { searchOrganizationMentionsContract } from '@/lib/api/contracts/organization-mentions'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { searchOrganizationMentionsUseCase } from '@/lib/mothership/chat/application/search-organization-mentions'

export const GET = defineInternalJsonRoute({
  contract: searchOrganizationMentionsContract,
  auth: internalSessionAuth,
  operation: searchOrganizationMentionsUseCase.operation,
  rateLimit: internalRateLimits.none({
    reason:
      'One read per settled `@` search in the chat box, like the per-workspace lists it replaces',
  }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params, query }) => ({ organizationId: params.id, query: query.q }),
  useCase: searchOrganizationMentionsUseCase,
})
