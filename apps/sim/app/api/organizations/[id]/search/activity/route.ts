import { getSearchActivityContract } from '@/lib/api/contracts/knowledge/search-activity'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  readSearchActivity,
  searchActivityOperations,
} from '@/lib/knowledge/application/search-activity'

export const dynamic = 'force-dynamic'

export const GET = defineInternalJsonRoute({
  contract: getSearchActivityContract,
  auth: internalSessionAuth,
  operation: searchActivityOperations.read,
  rateLimit: internalRateLimits.user({ bucketName: 'search-activity' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params, query }) => ({ ...query, organizationId: params.id }),
  useCase: readSearchActivity,
})
