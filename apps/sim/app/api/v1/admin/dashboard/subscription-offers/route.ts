import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { NextResponse } from 'next/server'
import {
  adminIssueSubscriptionOffersContract,
  adminListSubscriptionOffersContract,
} from '@/lib/api/contracts/v1/admin/subscription-offers'
import { parseRequest } from '@/lib/api/server'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import {
  issueSubscriptionOffers,
  listSubscriptionOffers,
} from '@/lib/billing/issued-subscriptions/offers'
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

const logger = createLogger('AdminSubscriptionOffersAPI')

export const GET = withRouteHandler(
  withAdminAuth(async (request) => {
    const parsed = await parseRequest(
      adminListSubscriptionOffersContract,
      request,
      {},
      { validationErrorResponse: adminValidationErrorResponse }
    )
    if (!parsed.success) return parsed.response
    try {
      return NextResponse.json(await listSubscriptionOffers(parsed.data.query))
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) return adminBadRequestResponse(error.message)
      logger.error('Failed to list subscription offers', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to list offers'))
    }
  })
)

export const POST = withRouteHandler(
  withAdminAuth(async (request) => {
    const parsed = await parseRequest(
      adminIssueSubscriptionOffersContract,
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
      const offers = await issueSubscriptionOffers({ offers: parsed.data.body.offers, actor })
      return singleResponse({ offers })
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) return adminBadRequestResponse(error.message)
      logger.error('Failed to issue subscription offers', { error })
      return adminInternalErrorResponse(getErrorMessage(error, 'Failed to issue offers'))
    }
  })
)
