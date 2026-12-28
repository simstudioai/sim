import {
  getCustomSourceSearchContract,
  removeCustomSourceSearchContract,
  saveCustomSourceSearchContract,
} from '@/lib/api/contracts/custom-search-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { customSourceSearchOperations } from '@/ee/sim-search/application/custom-source-operations'
import {
  readCustomSourceSearch,
  removeCustomSourceSearch,
  saveCustomSourceSearch,
} from '@/ee/sim-search/application/custom-source-search'

export const GET = defineInternalJsonRoute({
  contract: getCustomSourceSearchContract,
  auth: internalSessionAuth,
  operation: customSourceSearchOperations.read,
  rateLimit: internalRateLimits.none({ reason: 'Session-only organization settings' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({
    organizationId: params.id,
    sourceId: params.sourceId,
  }),
  useCase: readCustomSourceSearch,
  present: (state) => state,
})

export const PUT = defineInternalJsonRoute({
  contract: saveCustomSourceSearchContract,
  auth: internalSessionAuth,
  operation: customSourceSearchOperations.save,
  rateLimit: internalRateLimits.user({ bucketName: 'custom-search-sources' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    sourceId: params.sourceId,
    ...body,
  }),
  useCase: saveCustomSourceSearch,
  present: ({ saved, revision, trial }) => ({ saved, revision, trial }),
})

export const DELETE = defineInternalJsonRoute({
  contract: removeCustomSourceSearchContract,
  auth: internalSessionAuth,
  operation: customSourceSearchOperations.remove,
  rateLimit: internalRateLimits.none({ reason: 'Session-only organization settings' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    sourceId: params.sourceId,
    expectedRevision: query.expectedRevision,
  }),
  useCase: removeCustomSourceSearch,
  present: () => ({ success: true as const }),
})
