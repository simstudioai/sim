import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { adminDashboardRetryEnterpriseOwnerClaimContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { parseRequest } from '@/lib/api/server'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { retryLegacyOwnerClaim } from '@/lib/billing/issued-subscriptions/offers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getAdminAuditActor } from '@/app/api/v1/admin/dashboard/actor'
import { withAdminAuthParams } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
  adminInternalErrorResponse,
  adminValidationErrorResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminEnterpriseOwnerClaimRetryAPI')

/** Owner-claim admin routes the admin UI calls until it moves to `subscription-offers`; remove in SIM-941. */
export const POST = withRouteHandler(
  withAdminAuthParams<{ id: string }>(async (request, context) => {
    const parsed = await parseRequest(
      adminDashboardRetryEnterpriseOwnerClaimContract,
      request,
      context,
      { validationErrorResponse: adminValidationErrorResponse }
    )
    if (!parsed.success) return parsed.response
    try {
      const actor = await getAdminAuditActor(request)
      return singleResponse(await retryLegacyOwnerClaim(parsed.data.params.id, actor))
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) return adminBadRequestResponse(error.message)
      logger.error('Failed to retry Enterprise owner invitation', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to retry owner invitation'))
    }
  })
)
