import {
  getOrganizationDefaultMemberUsageLimitContract,
  updateOrganizationDefaultMemberUsageLimitContract,
} from '@/lib/api/contracts/organization'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalMemberUsageLimitErrorPolicy } from '@/lib/api/server/routes/member-usage-limits'
import { memberUsageLimitOperations } from '@/lib/billing/application/member-usage-limits/operations'
import {
  getOrganizationDefaultMemberUsageLimit,
  requireHostedMemberUsageLimits,
  updateOrganizationDefaultMemberUsageLimit,
} from '@/lib/billing/application/member-usage-limits/use-cases'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationDefaultMemberUsageLimitContract,
  operation: memberUsageLimitOperations.readDefault,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.none({
    reason: 'An authenticated organization admin read, like the member credit limit read.',
  }),
  beforeParse: requireHostedMemberUsageLimits,
  errorPolicy: internalMemberUsageLimitErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: getOrganizationDefaultMemberUsageLimit,
  present: (data) => ({ success: true, data }),
})

export const PUT = defineInternalJsonRoute({
  contract: updateOrganizationDefaultMemberUsageLimitContract,
  operation: memberUsageLimitOperations.updateDefault,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.none({
    reason: 'An authenticated organization admin mutation, like the member credit limit update.',
  }),
  beforeParse: requireHostedMemberUsageLimits,
  errorPolicy: internalMemberUsageLimitErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, creditLimit: body.creditLimit }),
  useCase: updateOrganizationDefaultMemberUsageLimit,
  present: ({ creditLimit }) => ({ success: true, data: { creditLimit } }),
})
