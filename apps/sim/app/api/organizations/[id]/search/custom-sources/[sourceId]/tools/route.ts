import { sortCustomSourceToolsContract } from '@/lib/api/contracts/custom-search-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import { sortOrganizationCustomSourceTools } from '@/ee/sim-search/application/custom-sources'

export const PUT = defineInternalJsonRoute({
  contract: sortCustomSourceToolsContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.sortTools,
  rateLimit: internalRateLimits.none({ reason: 'Session-only organization settings' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    sourceId: params.sourceId,
    ...body,
  }),
  useCase: sortOrganizationCustomSourceTools,
  present: () => ({ success: true as const }),
})
