import { tryCustomSourceSearchContract } from '@/lib/api/contracts/custom-search-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { customSourceSearchOperations } from '@/ee/sim-search/application/custom-source-operations'
import { tryCustomSourceSearch } from '@/ee/sim-search/application/custom-source-search'

export const POST = defineInternalJsonRoute({
  contract: tryCustomSourceSearchContract,
  auth: internalSessionAuth,
  operation: customSourceSearchOperations.try,
  rateLimit: internalRateLimits.user({ bucketName: 'custom-search-sources' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    sourceId: params.sourceId,
    ...body,
  }),
  useCase: tryCustomSourceSearch,
  present: (trial) => trial,
})
