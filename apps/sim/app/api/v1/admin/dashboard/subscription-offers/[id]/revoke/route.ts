import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { adminRevokeSubscriptionOfferContract } from '@/lib/api/contracts/v1/admin/subscription-offers'
import { parseRequest } from '@/lib/api/server'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import {
  revokeSubscriptionOffer,
  SubscriptionOfferNotFoundError,
} from '@/lib/billing/issued-subscriptions/offers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getAdminAuditActor } from '@/app/api/v1/admin/dashboard/actor'
import { withAdminAuthParams } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
  adminInternalErrorResponse,
  adminNotFoundResponse,
  adminValidationErrorResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminSubscriptionOfferRevokeAPI')

export const POST = withRouteHandler(
  withAdminAuthParams<{ id: string }>(async (request, context) => {
    const parsed = await parseRequest(adminRevokeSubscriptionOfferContract, request, context, {
      validationErrorResponse: adminValidationErrorResponse,
    })
    if (!parsed.success) return parsed.response
    try {
      const actor = await getAdminAuditActor(request)
      return singleResponse(await revokeSubscriptionOffer(parsed.data.params.id, actor))
    } catch (error) {
      if (error instanceof SubscriptionOfferNotFoundError) {
        return adminNotFoundResponse('Subscription offer')
      }
      if (error instanceof IssuedSubscriptionError) return adminBadRequestResponse(error.message)
      logger.error('Failed to revoke subscription offer', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to revoke the offer'))
    }
  })
)
