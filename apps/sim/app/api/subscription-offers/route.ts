import { type NextRequest, NextResponse } from 'next/server'
import { listPendingSubscriptionOffersContract } from '@/lib/api/contracts/subscription-offers'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { findOpenSubscriptionOffersForEmail } from '@/lib/billing/issued-subscriptions/offers'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

/**
 * Open offers waiting for the signed-in user's email, for the "an offer is waiting for you"
 * banner. Only a verified email sees them, since claiming without the link relies on it.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const session = await getSession()
  if (!session?.user?.id || !session.user.email) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  const parsed = await parseRequest(listPendingSubscriptionOffersContract, request, {})
  if (!parsed.success) return parsed.response
  if (!session.user.emailVerified) return NextResponse.json({ offers: [] })
  const offers = await findOpenSubscriptionOffersForEmail(session.user.email)
  return NextResponse.json({ offers })
})
