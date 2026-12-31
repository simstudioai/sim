import {
  v2GetOrganizationDefaultMemberUsageLimitContract,
  v2UpdateOrganizationDefaultMemberUsageLimitContract,
} from '@/lib/api/contracts/v2/organization-usage'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { memberUsageLimitOperations } from '@/lib/billing/application/member-usage-limits/operations'
import {
  getOrganizationDefaultMemberUsageLimit,
  requireHostedMemberUsageLimits,
  updateOrganizationDefaultMemberUsageLimit,
} from '@/lib/billing/application/member-usage-limits/use-cases'

export const GET = defineV2JsonRoute({
  contract: v2GetOrganizationDefaultMemberUsageLimitContract,
  operation: memberUsageLimitOperations.readDefault,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  beforeParse: requireHostedMemberUsageLimits,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: getOrganizationDefaultMemberUsageLimit,
  present: (data) => ({ data }),
})

export const PUT = defineV2JsonRoute({
  contract: v2UpdateOrganizationDefaultMemberUsageLimitContract,
  operation: memberUsageLimitOperations.updateDefault,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  beforeParse: requireHostedMemberUsageLimits,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: updateOrganizationDefaultMemberUsageLimit,
  present: ({ creditLimit }) => ({ data: { creditLimit } }),
})
