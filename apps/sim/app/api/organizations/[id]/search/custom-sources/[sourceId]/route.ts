import {
  getCustomSourceContract,
  removeCustomSourceContract,
  updateCustomSourceContract,
} from '@/lib/api/contracts/custom-search-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/redirect-url'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import {
  getOrganizationCustomSource,
  removeOrganizationCustomSource,
  updateOrganizationCustomSource,
} from '@/ee/sim-search/application/custom-sources'

export const GET = defineInternalJsonRoute({
  contract: getCustomSourceContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.get,
  rateLimit: internalRateLimits.none({ reason: 'Session-only organization settings' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, sourceId: params.sourceId }),
  useCase: getOrganizationCustomSource,
  present: ({ source }) => ({ source: { ...source, redirectUrl: getMcpOauthRedirectUrl() } }),
})

export const PUT = defineInternalJsonRoute({
  contract: updateCustomSourceContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.update,
  rateLimit: internalRateLimits.user({ bucketName: 'custom-search-sources' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    sourceId: params.sourceId,
    ...body,
  }),
  useCase: updateOrganizationCustomSource,
  present: ({ reconnect }) => ({ reconnect }),
})

export const DELETE = defineInternalJsonRoute({
  contract: removeCustomSourceContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.remove,
  rateLimit: internalRateLimits.none({ reason: 'Session-only organization settings' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, sourceId: params.sourceId }),
  useCase: removeOrganizationCustomSource,
  present: () => ({ success: true as const }),
})
