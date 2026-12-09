import { withdrawSponsorshipContinuationContract } from '@/lib/api/contracts/sponsorship'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { organizationBillingOperations } from '@/lib/billing/application/organization-billing/operations'
import { withdrawSponsorshipContinuationUseCase } from '@/lib/billing/application/organization-billing/sponsorship'

export const dynamic = 'force-dynamic'

export const POST = defineInternalJsonRoute({
  contract: withdrawSponsorshipContinuationContract,
  auth: internalSessionAuth,
  operation: organizationBillingOperations.sponsorshipManage,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-sponsorship' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: withdrawSponsorshipContinuationUseCase,
  present: (data) => ({ success: true, data }),
})
