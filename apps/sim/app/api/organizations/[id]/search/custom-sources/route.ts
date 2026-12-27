import {
  createCustomSourceContract,
  listCustomSourcesContract,
} from '@/lib/api/contracts/custom-search-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import {
  createOrganizationCustomSource,
  listOrganizationCustomSources,
} from '@/ee/sim-search/application/custom-sources'

export const GET = defineInternalJsonRoute({
  contract: listCustomSourcesContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.list,
  rateLimit: internalRateLimits.none({ reason: 'Session-only organization settings' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listOrganizationCustomSources,
  present: ({ sources }) => ({ sources }),
})

export const POST = defineInternalJsonRoute({
  contract: createCustomSourceContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.create,
  rateLimit: internalRateLimits.user({ bucketName: 'custom-search-sources' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  useCase: createOrganizationCustomSource,
  present: ({ sourceId, serverId }) => ({ sourceId, serverId }),
})
