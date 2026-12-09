import { getOrganizationSponsorshipContract } from '@/lib/api/contracts/sponsorship'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalBillingReadErrorPolicy } from '@/lib/api/server/routes/billing-read'
import { organizationBillingOperations } from '@/lib/billing/application/organization-billing/operations'
import { getOrganizationSponsorship } from '@/lib/billing/application/organization-billing/sponsorship'

export const dynamic = 'force-dynamic'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationSponsorshipContract,
  auth: internalSessionAuth,
  operation: organizationBillingOperations.sponsorshipRead,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-sponsorship' }),
  errorPolicy: internalBillingReadErrorPolicy,
  mapInput: ({ query }) => ({ organizationId: query.organizationId }),
  useCase: getOrganizationSponsorship,
  present: (data) => ({ success: true, data }),
})
