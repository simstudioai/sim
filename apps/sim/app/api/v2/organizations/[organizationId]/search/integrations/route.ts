import { v2ListSearchIntegrationsContract } from '@/lib/api/contracts/v2/search-integrations'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { listSearchIntegrations } from '@/ee/sim-search/application/search-integrations'

export const GET = defineV2JsonRoute({
  contract: v2ListSearchIntegrationsContract,
  operation: knowledgeOperations.listSearchIntegrations,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: listSearchIntegrations,
  present: (integrations) => ({
    data: integrations.map(
      ({ connectorType, approved, policy, available, configuredServiceSource }) => ({
        connectorType,
        enabled: approved,
        accessMode: policy?.accessMode ?? null,
        sourceId: policy?.sourceId ?? null,
        available: available ?? true,
        serviceAccountReady: configuredServiceSource,
      })
    ),
    nextCursor: null,
  }),
})
