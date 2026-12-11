import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { cleanUpMeetings } from '@/lib/meetings/cleanup'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Leaves the shortest scheduler timeout room for a meeting started at the deadline to finish. */
const CLEANUP_BUDGET_MS = 4 * 60_000

const logger = createLogger('CleanupMeetingsAPI')

/** Applies meeting transcript retention and purges deleted meetings; cron-authenticated. */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'meeting cleanup')
  if (authError) return authError

  const result = await cleanUpMeetings(CLEANUP_BUDGET_MS)
  if (result.failed > 0) {
    return NextResponse.json({ error: 'Failed to clean up meetings', ...result }, { status: 500 })
  }
  logger.info('Meetings cleaned up', { ...result })
  return NextResponse.json({ success: true, ...result })
})
