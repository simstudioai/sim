import {
  v2DeleteCustomSearchSourceContract,
  v2GetCustomSearchSourceContract,
  v2UpdateCustomSearchSourceContract,
} from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/redirect-url'
import { customSearchSourceWebUrl } from '@/ee/sim-search/api/custom-source-url'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import {
  getOrganizationCustomSource,
  removeOrganizationCustomSource,
  updateOrganizationCustomSource,
} from '@/ee/sim-search/application/custom-sources'

export const GET = defineV2JsonRoute({
  contract: v2GetCustomSearchSourceContract,
  operation: customSourceOperations.get,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: getOrganizationCustomSource,
  present: ({ source: { sourceId, ...source } }, { params }) => ({
    data: {
      ...source,
      id: sourceId,
      redirectUrl: getMcpOauthRedirectUrl(),
      webUrl: customSearchSourceWebUrl(params.organizationId, sourceId),
    },
  }),
})

export const PATCH = defineV2JsonRoute({
  contract: v2UpdateCustomSearchSourceContract,
  operation: customSourceOperations.update,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: updateOrganizationCustomSource,
  present: ({ reconnect }, { params }) => ({ data: { id: params.sourceId, reconnect } }),
})

export const DELETE = defineV2JsonRoute({
  contract: v2DeleteCustomSearchSourceContract,
  operation: customSourceOperations.remove,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: removeOrganizationCustomSource,
  present: (_, { params }) => ({ data: { id: params.sourceId, deleted: true as const } }),
})
