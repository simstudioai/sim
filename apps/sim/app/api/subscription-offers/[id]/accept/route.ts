import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { acceptSubscriptionOfferContract } from '@/lib/api/contracts/subscription-offers'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import {
  type AcceptSubscriptionOfferFailure,
  acceptSubscriptionOffer,
} from '@/lib/billing/issued-subscriptions/offers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

const logger = createLogger('SubscriptionOfferAcceptAPI')

const STATUS_BY_FAILURE: Record<AcceptSubscriptionOfferFailure, number> = {
  'not-found': 404,
  'invalid-token': 400,
  expired: 400,
  revoked: 400,
  'already-claimed': 409,
  'email-mismatch': 403,
  'already-in-organization': 409,
  'invalid-workspace-selection': 400,
  'workspace-invitation-limit': 400,
  'insufficient-seats': 400,
  'setup-blocked': 400,
  'server-error': 500,
}

export const POST = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const session = await getSession()
    if (!session?.user?.id || !session.user.email) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    const parsed = await parseRequest(acceptSubscriptionOfferContract, request, context)
    if (!parsed.success) return parsed.response
    const result = await acceptSubscriptionOffer({
      offerId: parsed.data.params.id,
      token: parsed.data.body.token,
      userId: session.user.id,
      userEmail: session.user.email,
      userName: session.user.name,
      workspaceIds: parsed.data.body.workspaceIds,
    })
    if (!result.success) {
      logger.warn('Subscription offer claim rejected', {
        offerId: parsed.data.params.id,
        reason: result.kind,
      })
      return NextResponse.json(
        { error: result.kind, ...(result.message ? { message: result.message } : {}) },
        { status: STATUS_BY_FAILURE[result.kind] }
      )
    }
    return NextResponse.json({
      success: true,
      organizationId: result.offer.organizationId,
      redirectPath: result.redirectPath,
    })
  }
)
