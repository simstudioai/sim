import { meeting as meetings } from '@sim/db/schema'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { loadMeetingReader, ownedMeetings } from '@/lib/meetings/access'
import { type MeetingInput, requireEnabled } from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { getMeeting } from '@/lib/meetings/repository'
import { summarizeAgain, withoutOwnerEdits } from '@/lib/meetings/summary/request'
import { startSummary } from '@/lib/meetings/summary/start'

type RetryContext = OrganizationUseCaseContext<MeetingInput & { replaceEdits: boolean }>

/**
 * Writes a meeting's summary again, for the person who recorded it: one that failed, or one that is
 * ready. A summary they edited is written over only when they say so, never quietly kept. Not while
 * the meeting is being recorded or summarized, and never one that was imported.
 */
export const retryMeetingSummary = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.retrySummary,
  authorizeResource: requireEnabled,
  async execute({ input: { meetingId, replaceEdits }, context }: RetryContext) {
    const reader = await loadMeetingReader(context)
    const retried = await summarizeAgain(
      and(
        eq(meetings.id, meetingId),
        isNull(meetings.importSource),
        ownedMeetings(context),
        inArray(meetings.status, ['ready', 'failed']),
        replaceEdits ? undefined : withoutOwnerEdits()
      ),
      { replacesEdits: replaceEdits }
    )
    const meeting = await getMeeting(reader, meetingId)
    if (!retried) {
      if (!meeting.isOwner) throw new MeetingNotFoundError()
      if (meeting.editedByOwnerAt && (meeting.status === 'ready' || meeting.status === 'failed'))
        throw new OrchestrationError(
          'conflict',
          'You edited this summary. Try again to replace your edits.'
        )
      throw new OrchestrationError('conflict', "This meeting can't be summarized again")
    }
    startSummary(meetingId)
    return meeting
  },
})
