import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { sweepActivityHistory } from '@/lib/organizations/member-activity/retention'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const logger = createLogger('CleanupActivityHistoryAPI')

/** Removes organization adoption history and People directory changes past their retention windows; cron-authenticated. */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'activity history cleanup')
  if (authError) return authError

  try {
    const result = await sweepActivityHistory()
    logger.info('Activity history swept', result)
    return NextResponse.json({ success: true, ...result })
  } catch (error) {
    logger.error('Failed to sweep activity history', { error })
    return NextResponse.json(
      { error: getErrorMessage(error, 'Failed to sweep activity history') },
      { status: 500 }
    )
  }
})
