import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { claimInactiveWorkspaceReports } from '@/lib/organizations/inactive-workspace-report'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const logger = createLogger('InactiveWorkspaceReportAPI')

/** Queues this month's inactive workspace report for each organization with it on; cron-authenticated. */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'inactive workspace report')
  if (authError) return authError

  try {
    const claimed = await claimInactiveWorkspaceReports()
    logger.info('Queued inactive workspace reports', { claimed })
    return NextResponse.json({ success: true, claimed })
  } catch (error) {
    logger.error('Failed to queue inactive workspace reports', { error })
    return NextResponse.json(
      { error: getErrorMessage(error, 'Failed to queue inactive workspace reports') },
      { status: 500 }
    )
  }
})
