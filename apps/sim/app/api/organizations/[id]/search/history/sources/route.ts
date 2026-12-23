import { removeSearchHistorySourcesContract } from '@/lib/api/contracts/knowledge/search-history'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  removeSearchHistorySources,
  searchHistoryOperations,
} from '@/ee/sim-search/application/search-history'

export const DELETE = defineInternalJsonRoute({
  contract: removeSearchHistorySourcesContract,
  auth: internalSessionAuth,
  operation: searchHistoryOperations.removeSources,
  rateLimit: internalRateLimits.user({ bucketName: 'search-history-write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  parseOptions: { maxBodyBytes: 96 * 1024 },
  mapInput: ({ params, body }) => ({ organizationId: params.id, urls: body.urls }),
  useCase: removeSearchHistorySources,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
