import {
  readSourceDiscoveryContract,
  startSourceDiscoveryContract,
} from '@/lib/api/contracts/knowledge/source-discovery'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { searchSourceOperations } from '@/lib/knowledge/application/operations'
import {
  readSourceDiscovery,
  startSourceDiscovery,
} from '@/lib/knowledge/application/source-discovery'

export const POST = defineInternalJsonRoute({
  contract: startSourceDiscoveryContract,
  operation: searchSourceOperations.startDiscovery,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'source-discovery' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: startSourceDiscovery,
  present: (data) => ({ success: true, data }),
})

export const GET = defineInternalJsonRoute({
  contract: readSourceDiscoveryContract,
  operation: searchSourceOperations.readDiscovery,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'source-discovery-status' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: readSourceDiscovery,
  present: (data) => ({ success: true, data }),
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
