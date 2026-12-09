import { adminExtendSponsorshipContract } from '@/lib/api/contracts/v1/admin/sponsorship-lifecycle'
import { adminApiRateLimit, adminDashboardAuth } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { extendSponsorshipUseCase } from '@/lib/billing/sponsorships/application'
import { sponsorshipLifecycleErrorPolicy } from '@/app/api/v1/admin/dashboard/sponsored-organizations/[organizationId]/error-policy'
import {
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
} from '@/app/api/v1/admin/responses'

export const POST = defineInternalJsonRoute({
  contract: adminExtendSponsorshipContract,
  auth: adminDashboardAuth,
  operation: extendSponsorshipUseCase.operation,
  useCase: extendSponsorshipUseCase,
  rateLimit: adminApiRateLimit,
  errorPolicy: sponsorshipLifecycleErrorPolicy('extend'),
  parseOptions: {
    validationErrorResponse: adminValidationErrorResponse,
    invalidJsonResponse: adminInvalidJsonResponse,
  },
  mapInput: ({ params, body }) => ({ organizationId: params.organizationId, endsAt: body.endsAt }),
  present: (result) => ({ data: result }),
})
