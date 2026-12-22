import {
  ORGANIZATION_SEARCH_MAX_BODY_BYTES,
  v2SearchOrganizationContract,
} from '@/lib/api/contracts/v2/organization-search'
import {
  defineV2JsonRoute,
  v2OrchestrationErrorPolicy,
  v2RateLimits,
} from '@/lib/api/server/routes'
import { organizationForms } from '@/lib/knowledge/application/operations'
import { organizationSearchAuth } from '@/ee/sim-search/api/organization-search-auth'
import { searchOrganization } from '@/ee/sim-search/application/organization-search-api'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/** POST /api/v2/organizations/{organizationId}/search — Search the organization's connected sources. */
export const POST = defineV2JsonRoute({
  contract: v2SearchOrganizationContract,
  operation: organizationForms.search,
  auth: organizationSearchAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrchestrationErrorPolicy,
  parseOptions: { maxBodyBytes: ORGANIZATION_SEARCH_MAX_BODY_BYTES },
  mapInput: ({ params, body }) => ({ organizationId: params.organizationId, search: body }),
  useCase: searchOrganization,
  present: (data) => ({ data }),
})
