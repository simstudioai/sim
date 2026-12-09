import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { adminDashboardReviewEnterpriseOwnerClaimContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { parseRequest } from '@/lib/api/server'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { reviewLegacyOwnerClaim } from '@/lib/billing/issued-subscriptions/offers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { withAdminAuth } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
  adminInternalErrorResponse,
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminEnterpriseOwnerClaimReviewAPI')

/** Owner-claim admin routes the admin UI calls until it moves to `subscription-offers`; remove in SIM-941. */
export const POST = withRouteHandler(
  withAdminAuth(async (request) => {
    const parsed = await parseRequest(
      adminDashboardReviewEnterpriseOwnerClaimContract,
      request,
      {},
      {
        validationErrorResponse: adminValidationErrorResponse,
        invalidJsonResponse: adminInvalidJsonResponse,
      }
    )
    if (!parsed.success) return parsed.response
    try {
      return singleResponse(await reviewLegacyOwnerClaim(parsed.data.body))
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) return adminBadRequestResponse(error.message)
      logger.error('Failed to review Enterprise owner claim', { error })
      return adminInternalErrorResponse(
        getErrorMessage(error, 'Failed to review the Enterprise owner invitation')
      )
    }
  })
)
