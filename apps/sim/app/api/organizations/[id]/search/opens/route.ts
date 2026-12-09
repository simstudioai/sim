import { recordSearchOpenContract } from '@/lib/api/contracts/knowledge/search-activity'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  recordSearchOpen,
  searchActivityOperations,
} from '@/lib/knowledge/application/search-activity'

export const POST = defineInternalJsonRoute({
  contract: recordSearchOpenContract,
  auth: internalSessionAuth,
  operation: searchActivityOperations.recordOpen,
  rateLimit: internalRateLimits.user({ bucketName: 'search-opens-write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  useCase: recordSearchOpen,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
