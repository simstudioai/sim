import { toDashboardProvisioning } from '@/lib/admin/dashboard'
import { adminDashboardIssueSponsorshipContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminApiRateLimit, adminDashboardAuth } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { issueSponsorship } from '@/lib/billing/sponsorships/application'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'
import {
  adminInvalidJsonResponse,
  adminOrchestrationErrorPolicy,
  adminValidationErrorResponse,
} from '@/app/api/v1/admin/responses'

export const POST = defineInternalJsonRoute({
  contract: adminDashboardIssueSponsorshipContract,
  auth: adminDashboardAuth,
  operation: sponsorshipOperations.issue,
  rateLimit: adminApiRateLimit,
  errorPolicy: adminOrchestrationErrorPolicy,
  parseOptions: {
    validationErrorResponse: adminValidationErrorResponse,
    invalidJsonResponse: adminInvalidJsonResponse,
  },
  mapInput: ({ body }) => body,
  useCase: issueSponsorship,
  present(result) {
    if (result.plan === 'enterprise') {
      return {
        data: { plan: result.plan, provisioning: toDashboardProvisioning(result.provisioning) },
      }
    }
    const { issued } = result
    return {
      data: {
        plan: result.plan,
        operationId: issued.operationId,
        organizationId: issued.organizationId,
        subscriptionId: issued.subscriptionId,
        seats: issued.seats,
        endsAt: issued.endsAt,
      },
    }
  },
})
