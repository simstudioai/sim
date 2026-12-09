import { adminConvertSponsorshipContract } from '@/lib/api/contracts/v1/admin/sponsorship-lifecycle'
import { adminApiRateLimit, adminDashboardAuth } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { convertSponsorshipUseCase } from '@/lib/billing/sponsorships/application'
import { sponsorshipLifecycleErrorPolicy } from '@/app/api/v1/admin/dashboard/sponsored-organizations/[organizationId]/error-policy'
import {
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
} from '@/app/api/v1/admin/responses'

export const POST = defineInternalJsonRoute({
  contract: adminConvertSponsorshipContract,
  auth: adminDashboardAuth,
  operation: convertSponsorshipUseCase.operation,
  useCase: convertSponsorshipUseCase,
  rateLimit: adminApiRateLimit,
  errorPolicy: sponsorshipLifecycleErrorPolicy('convert'),
  parseOptions: {
    validationErrorResponse: adminValidationErrorResponse,
    invalidJsonResponse: adminInvalidJsonResponse,
  },
  mapInput: ({ params, body }) => ({
    organizationId: params.organizationId,
    enterprise: body.enterprise,
  }),
  present: (result) => ({ data: result }),
})
