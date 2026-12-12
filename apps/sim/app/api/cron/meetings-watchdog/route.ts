import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { endAbandonedRecordings } from '@/lib/meetings/recording'
import { failAbandonedSummaries } from '@/lib/meetings/summary/store'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Ends recordings whose Mac has gone silent, and gives up on summaries nothing will write; cron-authenticated. */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'meetings watchdog')
  if (authError) return authError

  const recordings = await endAbandonedRecordings()
  const result = { ...recordings, unsummarized: await failAbandonedSummaries() }
  if (result.failed > 0) {
    return NextResponse.json({ error: 'Failed to end recordings', ...result }, { status: 500 })
  }
  return NextResponse.json({ success: true, ...result })
})
