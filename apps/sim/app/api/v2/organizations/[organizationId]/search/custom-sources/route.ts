import {
  v2CreateCustomSearchSourceContract,
  v2ListCustomSearchSourcesContract,
} from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { accountsWebUrl, customSearchSourceWebUrl } from '@/ee/sim-search/api/custom-source-url'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import {
  createOrganizationCustomSource,
  listOrganizationCustomSources,
} from '@/ee/sim-search/application/custom-sources'

export const GET = defineV2JsonRoute({
  contract: v2ListCustomSearchSourcesContract,
  operation: customSourceOperations.list,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: listOrganizationCustomSources,
  present: ({ sources, canManage }, { params }) => ({
    data: sources.map(({ sourceId, name, status, account }) => ({
      id: sourceId,
      name,
      status,
      account,
      webUrl: canManage
        ? customSearchSourceWebUrl(params.organizationId, sourceId)
        : accountsWebUrl(params.organizationId),
    })),
    nextCursor: null,
  }),
})

export const POST = defineV2JsonRoute({
  contract: v2CreateCustomSearchSourceContract,
  operation: customSourceOperations.create,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: createOrganizationCustomSource,
  present: ({ sourceId, name }, { params }) => ({
    data: {
      id: sourceId,
      name,
      webUrl: customSearchSourceWebUrl(params.organizationId, sourceId),
    },
  }),
})
