import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { billingPortalBodySchema } from '@/lib/api/contracts/subscription'
import { getSession } from '@/lib/auth'
import { resolveBillingPortalCustomer } from '@/lib/billing/portal'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { OrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'

const logger = createLogger('BillingPortal')

export const POST = withRouteHandler(async (request: NextRequest) => {
  const session = await getSession()

  try {
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await request.json().catch(() => ({}))
    const parsedBody = billingPortalBodySchema.safeParse(body)
    if (!parsedBody.success) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }
    const context = parsedBody.data.context
    const organizationId = parsedBody.data.organizationId
    const returnUrl =
      parsedBody.data.returnUrl || `${getBaseUrl()}${APP_ENTRY_PATH}?billing=updated`

    let stripeCustomerId: string
    try {
      stripeCustomerId = await resolveBillingPortalCustomer({
        userId: session.user.id,
        context,
        organizationId,
      })
    } catch (error) {
      if (!(error instanceof OrchestrationError)) throw error
      return NextResponse.json(
        { error: error.message },
        { status: statusForOrchestrationError(error.code) }
      )
    }

    const stripe = requireStripeClient()
    const portal = await stripe.billingPortal.sessions.create({
      customer: stripeCustomerId,
      return_url: returnUrl,
    })

    return NextResponse.json({ url: portal.url })
  } catch (error) {
    logger.error('Failed to create billing portal session', { error })
    return NextResponse.json({ error: 'Failed to create billing portal session' }, { status: 500 })
  }
})
