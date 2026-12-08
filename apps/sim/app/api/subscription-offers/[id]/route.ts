import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { getSubscriptionOfferContract } from '@/lib/api/contracts/subscription-offers'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import {
  getSubscriptionOfferDetails,
  SubscriptionOfferEmailMismatchError,
} from '@/lib/billing/issued-subscriptions/offers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

const logger = createLogger('SubscriptionOfferAPI')

export const GET = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const session = await getSession()
    if (!session?.user?.id || !session.user.email) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    const parsed = await parseRequest(getSubscriptionOfferContract, request, context)
    if (!parsed.success) return parsed.response
    try {
      const details = await getSubscriptionOfferDetails({
        offerId: parsed.data.params.id,
        token: parsed.data.query.token ?? null,
        userId: session.user.id,
        userEmail: session.user.email,
      })
      if (!details) return NextResponse.json({ error: 'not-found' }, { status: 404 })
      return NextResponse.json(details)
    } catch (error) {
      if (error instanceof SubscriptionOfferEmailMismatchError) {
        return NextResponse.json(
          { error: 'email-mismatch', message: error.message },
          { status: 403 }
        )
      }
      if (error instanceof IssuedSubscriptionError) {
        return NextResponse.json(
          { error: 'setup-blocked', message: error.message },
          { status: 400 }
        )
      }
      logger.error('Failed to load subscription offer', { offerId: parsed.data.params.id, error })
      return NextResponse.json({ error: 'server-error' }, { status: 500 })
    }
  }
)
