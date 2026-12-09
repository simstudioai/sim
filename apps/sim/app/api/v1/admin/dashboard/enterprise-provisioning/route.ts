import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { toDashboardProvisioning } from '@/lib/admin/dashboard'
import { adminDashboardIssueEnterpriseContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { parseRequest } from '@/lib/api/server'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { issueEnterpriseProvisioning } from '@/lib/billing/enterprise-provisioning'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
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

const logger = createLogger('AdminEnterpriseProvisioningAPI')

export const POST = withRouteHandler(
  withAdminAuth(async (request) => {
    const parsed = await parseRequest(
      adminDashboardIssueEnterpriseContract,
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
      const { usageLimitDollars, ...body } = parsed.data.body
      return singleResponse(
        toDashboardProvisioning(
          await issueEnterpriseProvisioning({
            ...body,
            usageLimitCredits:
              usageLimitDollars === undefined ? undefined : dollarsToCredits(usageLimitDollars),
            requestedByEmail: actor.email ?? 'admin-api',
            requestedByUserId: actor.id,
            requestedByName: actor.name,
          })
        )
      )
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) return adminBadRequestResponse(error.message)
      logger.error('Failed to enqueue Enterprise provisioning', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to issue Enterprise plan'))
    }
  })
)
