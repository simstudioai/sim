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
  rateLimit: internalRateLimits.user({
    bucketName: 'organization-mentions',
    config: { maxTokens: 120, refillRate: 60, refillIntervalMs: 60_000 },
  }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params, query }) => ({ organizationId: params.id, query: query.q }),
  useCase: searchOrganizationMentionsUseCase,
})
