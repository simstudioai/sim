import { startSponsorshipContinuationContract } from '@/lib/api/contracts/sponsorship'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { organizationBillingOperations } from '@/lib/billing/application/organization-billing/operations'
import { startSponsorshipContinuation } from '@/lib/billing/application/organization-billing/sponsorship'

export const dynamic = 'force-dynamic'

export const POST = defineInternalJsonRoute({
  contract: startSponsorshipContinuationContract,
  auth: internalSessionAuth,
  operation: organizationBillingOperations.sponsorshipManage,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-sponsorship' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: startSponsorshipContinuation,
  present: (data) => data,
})
