import { removeSearchHistorySourcesContract } from '@/lib/api/contracts/knowledge/search-history'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { SEARCH_HISTORY_LIMIT } from '@/lib/knowledge/search/history/limits'
import {
  removeSearchHistorySources,
  searchHistoryOperations,
} from '@/ee/sim-search/application/search-history'

/**
 * The largest body the contract accepts: every URL at its 4,096-character cap, each character at
 * its widest in JSON (a control character escapes to six bytes), plus the envelope.
 */
const MAX_BODY_BYTES = SEARCH_HISTORY_LIMIT * 4096 * 6 + 1024

export const DELETE = defineInternalJsonRoute({
  contract: removeSearchHistorySourcesContract,
  auth: internalSessionAuth,
  operation: searchHistoryOperations.removeSources,
  rateLimit: internalRateLimits.user({ bucketName: 'search-history-write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  parseOptions: { maxBodyBytes: MAX_BODY_BYTES },
  mapInput: ({ params, body }) => ({ organizationId: params.id, urls: body.urls }),
  useCase: removeSearchHistorySources,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
