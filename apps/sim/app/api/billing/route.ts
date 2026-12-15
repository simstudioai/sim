import { dbReplica } from '@sim/db'
import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { getUserBillingContract } from '@/lib/api/contracts/subscription'
import { parseRequest } from '@/lib/api/server'
import { internalBillingReadErrorPolicy } from '@/lib/api/server/routes/billing-read'
import { getSession } from '@/lib/auth'
import { getPersonalBillingSummary } from '@/lib/billing/core/billing'
import { hasPrepaidTrialRefusal, isProTrialEligible } from '@/lib/billing/trial'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getUserOrganization, getUserTeamMembership } from '@/lib/organizations/membership-read'

const logger = createLogger('PersonalBillingAPI')

/**
 * The viewer's own billing: their personal subscription, usage and trial eligibility. An
 * organization's billing is read through its billing summary instead.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const session = await getSession()

  try {
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const parsed = await parseRequest(getUserBillingContract, request, {})
    if (!parsed.success) return parsed.response

    const [personalBilling, proTrialEligible, prepaidTrialRefused] = await Promise.all([
      getPersonalBillingSummary(session.user.id, dbReplica),
      isProTrialEligible(session.user.id, dbReplica),
      hasPrepaidTrialRefusal(session.user.id, dbReplica),
    ])

    return NextResponse.json({
      success: true,
      context: 'user',
      data: {
        ...personalBilling,
        proTrialEligible,
        proTrialSkippable: proTrialEligible && prepaidTrialRefused,
      },
    })
  } catch (error) {
    logger.error('Failed to get personal billing', { userId: session?.user?.id, error })

    const recoverable = internalBillingReadErrorPolicy.project(error)
    if (recoverable)
      return NextResponse.json(recoverable.body, {
        status: recoverable.status,
        headers: recoverable.headers,
      })

    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
})
