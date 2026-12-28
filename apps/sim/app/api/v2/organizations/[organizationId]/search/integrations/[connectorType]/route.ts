import { v2UpdateSearchIntegrationContract } from '@/lib/api/contracts/v2/search-integrations'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { defaultLiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import { approveSearchIntegration } from '@/ee/sim-search/application/search-integrations'

export const PATCH = defineV2JsonRoute({
  contract: v2UpdateSearchIntegrationContract,
  operation: knowledgeOperations.approveSearchIntegration,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body: { enabled, accessMode, sourceId } }) => ({
    ...params,
    approved: enabled,
    requireSource: true,
    ...(accessMode ? { policy: { ...defaultLiveSearchPolicy(), accessMode, sourceId } } : {}),
  }),
  useCase: approveSearchIntegration,
  present: ({ connectorType, approved }) => ({ data: { connectorType, enabled: approved } }),
})
