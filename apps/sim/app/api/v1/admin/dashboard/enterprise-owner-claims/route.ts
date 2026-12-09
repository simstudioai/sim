import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import {
  adminDashboardCreateEnterpriseOwnerClaimContract,
  adminDashboardListEnterpriseOwnerClaimsContract,
} from '@/lib/api/contracts/v1/admin/dashboard'
import { parseRequest } from '@/lib/api/server'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import {
  createLegacyOwnerClaim,
  listLegacyOwnerClaims,
} from '@/lib/billing/issued-subscriptions/offers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getAdminAuditActor } from '@/app/api/v1/admin/dashboard/actor'
import { withAdminAuth } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
  adminInternalErrorResponse,
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
  listResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminEnterpriseOwnerClaimsAPI')

/** Owner-claim admin routes the admin UI calls until it moves to `subscription-offers`; remove in SIM-941. */
export const GET = withRouteHandler(
  withAdminAuth(async (request) => {
    const parsed = await parseRequest(
      adminDashboardListEnterpriseOwnerClaimsContract,
      request,
      {},
      { validationErrorResponse: adminValidationErrorResponse }
    )
    if (!parsed.success) return parsed.response
    try {
      const { limit, offset } = parsed.data.query
      const result = await listLegacyOwnerClaims({ limit, offset })
      return listResponse(result.data, {
        total: result.total,
        limit,
        offset,
        hasMore: offset + result.data.length < result.total,
      })
    } catch (error) {
      logger.error('Failed to list Enterprise owner claims', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to list owner invitations'))
    }
  })
)

export const POST = withRouteHandler(
  withAdminAuth(async (request) => {
    const parsed = await parseRequest(
      adminDashboardCreateEnterpriseOwnerClaimContract,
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
      return singleResponse(await createLegacyOwnerClaim(parsed.data.body, actor))
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) return adminBadRequestResponse(error.message)
      logger.error('Failed to create Enterprise owner claim', { error })
      return adminInternalErrorResponse(
        getErrorMessage(error, 'Failed to invite the Enterprise owner')
      )
    }
  })
)
