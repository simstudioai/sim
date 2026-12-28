import {
  v2DeleteCustomSearchSourceSetupContract,
  v2GetCustomSearchSourceSetupContract,
  v2SaveCustomSearchSourceSetupContract,
} from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { customSourceSearchOperations } from '@/ee/sim-search/application/custom-source-operations'
import {
  readCustomSourceSearch,
  removeCustomSourceSearch,
  saveCustomSourceSearch,
} from '@/ee/sim-search/application/custom-source-search'

export const GET = defineV2JsonRoute({
  contract: v2GetCustomSearchSourceSetupContract,
  operation: customSourceSearchOperations.read,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: readCustomSourceSearch,
  present: (data) => ({ data }),
})

export const PUT = defineV2JsonRoute({
  contract: v2SaveCustomSearchSourceSetupContract,
  operation: customSourceSearchOperations.save,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: saveCustomSourceSearch,
  present: ({ saved, revision, trial }) => ({ data: { saved, revision, trial } }),
})

export const DELETE = defineV2JsonRoute({
  contract: v2DeleteCustomSearchSourceSetupContract,
  operation: customSourceSearchOperations.remove,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, query }) => ({ ...params, ...query }),
  useCase: removeCustomSourceSearch,
  present: (_, { params }) => ({ data: { id: params.sourceId, deleted: true as const } }),
})
