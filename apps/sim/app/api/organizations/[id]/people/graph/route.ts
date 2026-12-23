import { getPeopleGraphContract } from '@/lib/api/contracts/people'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { getPeopleGraph } from '@/lib/people/application/use-cases'

export const GET = defineInternalJsonRoute({
  contract: getPeopleGraphContract,
  operation: getPeopleGraph.operation,
  useCase: getPeopleGraph,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'people' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params }) => ({ organizationId: params.id }),
})
