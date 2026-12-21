import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { endAbandonedRecordings } from '@/lib/meetings/recording'
import { deleteStaleMeetingAudio } from '@/lib/meetings/refine/sweep'
import { failAbandonedSummaries } from '@/lib/meetings/summary/store'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** When the audio sweep stops, which leaves the route's `maxDuration` room to record it and answer. */
const AUDIO_SWEEP_DEADLINE_MS = 45_000

/**
 * Ends recordings whose Mac has gone silent, gives up on summaries nothing will write, and deletes
 * meeting audio kept too long; cron-authenticated.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'meetings watchdog')
  if (authError) return authError

  const deadline = AbortSignal.timeout(AUDIO_SWEEP_DEADLINE_MS)
  const recordings = await endAbandonedRecordings()
  const unsummarized = await failAbandonedSummaries()
  const audio = await deleteStaleMeetingAudio(deadline)
  const result = {
    ...recordings,
    unsummarized,
    staleAudioDeleted: audio.deleted,
    staleAudioFailed: audio.failed,
  }
  // Audio that storage would not delete is logged and tried again next run, never failing the cron.
  if (result.failed > 0) {
    return NextResponse.json({ error: 'Meetings watchdog failed', ...result }, { status: 500 })
  }
  return NextResponse.json({ success: true, ...result })
})
