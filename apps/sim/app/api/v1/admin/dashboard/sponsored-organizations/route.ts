import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { getAdminRequestPrincipal } from '@/lib/admin/credentials/request-principal'
import { toDashboardProvisioning } from '@/lib/admin/dashboard'
import { adminDashboardIssueSponsorshipContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { parseRequest } from '@/lib/api/server'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { issueSponsorship } from '@/lib/billing/sponsorships/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getAdminAuditActor } from '@/app/api/v1/admin/dashboard/actor'
import { withAdminAuth } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
  adminForbiddenResponse,
  adminInternalErrorResponse,
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminSponsoredOrganizationsAPI')

export const POST = withRouteHandler(
  withAdminAuth(async (request) => {
    const parsed = await parseRequest(
      adminDashboardIssueSponsorshipContract,
      request,
      {},
      {
        validationErrorResponse: adminValidationErrorResponse,
        invalidJsonResponse: adminInvalidJsonResponse,
      }
    )
    if (!parsed.success) return parsed.response
    const principal = getAdminRequestPrincipal(request)
    if (!principal) throw new Error('Admin middleware recorded no principal for this request')
    try {
      const actor = await getAdminAuditActor(request)
      const result = await issueSponsorship.execute({
        principal,
        input: {
          terms: parsed.data.body,
          requester: {
            requestedByEmail: actor.email ?? 'admin-api',
            requestedByUserId: actor.id,
            requestedByName: actor.name,
          },
        },
      })
      if (result.plan === 'enterprise') {
        return singleResponse({
          plan: result.plan,
          provisioning: toDashboardProvisioning(result.provisioning),
        })
      }
      const { issued } = result
      return singleResponse({
        plan: result.plan,
        operationId: issued.operationId,
        organizationId: issued.organizationId,
        subscriptionId: issued.subscriptionId,
        seats: issued.seats,
        endsAt: issued.endsAt,
      })
    } catch (error) {
      if (error instanceof OrchestrationError && error.code === 'forbidden') {
        return adminForbiddenResponse(error.message)
      }
      if (error instanceof IssuedSubscriptionError) {
        return adminBadRequestResponse(error.message)
      }
      logger.error('Failed to issue sponsorship', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to issue sponsorship'))
    }
  })
)
