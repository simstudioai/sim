import { refreshCustomSourceToolsContract } from '@/lib/api/contracts/custom-search-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import { refreshOrganizationCustomSourceTools } from '@/ee/sim-search/application/custom-sources'

export const POST = defineInternalJsonRoute({
  contract: refreshCustomSourceToolsContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.refreshTools,
  rateLimit: internalRateLimits.user({ bucketName: 'custom-search-sources' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, sourceId: params.sourceId }),
  useCase: refreshOrganizationCustomSourceTools,
  present: () => ({ success: true as const }),
})
