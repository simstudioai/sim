import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { toDashboardProvisioning } from '@/lib/admin/dashboard'
import { adminDashboardIssueSponsorshipContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { parseRequest } from '@/lib/api/server'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import {
  EnterpriseProvisioningError,
  issueEnterpriseProvisioning,
} from '@/lib/billing/enterprise-provisioning'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { issueSponsoredTeam } from '@/lib/billing/sponsorships/team-issue'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getAdminAuditActor } from '@/app/api/v1/admin/dashboard/actor'
import { withAdminAuth } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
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
    try {
      const actor = await getAdminAuditActor(request)
      const requestedBy = {
        requestedByEmail: actor.email ?? 'admin-api',
        requestedByUserId: actor.id,
        requestedByName: actor.name,
      }
      const body = parsed.data.body
      if (body.plan === 'enterprise') {
        const { plan, endsAt, usageLimitDollars, ...terms } = body
        const view = await issueEnterpriseProvisioning({
          ...terms,
          usageLimitCredits:
            usageLimitDollars === undefined ? undefined : dollarsToCredits(usageLimitDollars),
          sponsorshipEndsAt: endsAt,
          ...requestedBy,
        })
        return singleResponse({
          plan: 'enterprise' as const,
          provisioning: toDashboardProvisioning(view),
        })
      }
      const result = await issueSponsoredTeam({
        ownerUserId: body.ownerUserId,
        organizationName: body.organizationName,
        tier: body.plan === 'max_for_teams' ? 'max' : 'pro',
        seats: body.seats,
        endsAt: body.endsAt,
        ...requestedBy,
      })
      return singleResponse({
        plan: body.plan,
        operationId: result.operationId,
        organizationId: result.organizationId,
        subscriptionId: result.subscriptionId,
        seats: result.seats,
        endsAt: result.endsAt,
      })
    } catch (error) {
      if (
        error instanceof EnterpriseProvisioningError ||
        error instanceof IssuedSubscriptionError
      ) {
        return adminBadRequestResponse(error.message)
      }
      logger.error('Failed to issue sponsorship', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to issue sponsorship'))
    }
  })
)
