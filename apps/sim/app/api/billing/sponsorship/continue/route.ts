import { continueSponsorshipContract } from '@/lib/api/contracts/sponsorship'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { organizationBillingOperations } from '@/lib/billing/application/organization-billing/operations'
import { continueSponsorship } from '@/lib/billing/application/organization-billing/sponsorship'

export const dynamic = 'force-dynamic'

export const POST = defineInternalJsonRoute({
  contract: continueSponsorshipContract,
  auth: internalSessionAuth,
  operation: organizationBillingOperations.sponsorshipManage,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-sponsorship' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: continueSponsorship,
  present: (data) => ({ success: true, data }),
})
