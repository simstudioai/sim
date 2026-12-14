import { useEffect, useReducer } from 'react'
import { getMeetingRecorder } from '@/lib/desktop/meetings'
import { hear, NOTHING_HEARD } from '@/app/(site)/o/[organizationId]/meetings/[meetingId]/live-transcript'

/** What this Mac hears of a meeting, as it hears it. */
export function useLiveTranscript(meetingId: string) {
  const [heard, dispatch] = useReducer(hear, NOTHING_HEARD)
  useEffect(
    () =>
      getMeetingRecorder()?.onTranscript((event) => {
        if (event.meetingId === meetingId) dispatch(event)
      }),
    [meetingId]
  )
  return heard
}
