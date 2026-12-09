import { adminEndSponsorshipContract } from '@/lib/api/contracts/v1/admin/sponsorship-lifecycle'
import { adminApiRateLimit, adminDashboardAuth } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { endSponsorshipUseCase } from '@/lib/billing/sponsorships/application'
import { sponsorshipLifecycleErrorPolicy } from '@/app/api/v1/admin/dashboard/sponsored-organizations/[organizationId]/error-policy'
import {
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
} from '@/app/api/v1/admin/responses'

export const POST = defineInternalJsonRoute({
  contract: adminEndSponsorshipContract,
  auth: adminDashboardAuth,
  operation: endSponsorshipUseCase.operation,
  useCase: endSponsorshipUseCase,
  rateLimit: adminApiRateLimit,
  errorPolicy: sponsorshipLifecycleErrorPolicy('end'),
  parseOptions: {
    validationErrorResponse: adminValidationErrorResponse,
    invalidJsonResponse: adminInvalidJsonResponse,
  },
  mapInput: ({ params }) => ({ organizationId: params.organizationId }),
  present: (result) => ({ data: result }),
})
