import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { adminDashboardRevokeEnterpriseOwnerClaimContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { parseRequest } from '@/lib/api/server'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { revokeLegacyOwnerClaim } from '@/lib/billing/issued-subscriptions/offers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getAdminAuditActor } from '@/app/api/v1/admin/dashboard/actor'
import { withAdminAuthParams } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
  adminInternalErrorResponse,
  adminValidationErrorResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminEnterpriseOwnerClaimRevokeAPI')

/** Owner-claim admin routes the admin UI calls until it moves to `subscription-offers`; remove in SIM-941. */
export const POST = withRouteHandler(
  withAdminAuthParams<{ id: string }>(async (request, context) => {
    const parsed = await parseRequest(
      adminDashboardRevokeEnterpriseOwnerClaimContract,
      request,
      context,
      { validationErrorResponse: adminValidationErrorResponse }
    )
    if (!parsed.success) return parsed.response
    try {
      const actor = await getAdminAuditActor(request)
      return singleResponse(await revokeLegacyOwnerClaim(parsed.data.params.id, actor))
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) return adminBadRequestResponse(error.message)
      logger.error('Failed to revoke Enterprise owner invitation', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to revoke owner invitation'))
    }
  })
)
