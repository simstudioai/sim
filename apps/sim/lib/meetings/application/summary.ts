import { db } from '@sim/db'
import { meetingSummary, meeting as meetings } from '@sim/db/schema'
import { and, eq, isNotNull, isNull, notExists, or } from 'drizzle-orm'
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
import { summarizeAgain } from '@/lib/meetings/summary/request'
import { startSummary } from '@/lib/meetings/summary/start'

type RetryContext = OrganizationUseCaseContext<MeetingInput & { replaceEdits: boolean }>

/** A ready summary its owner edited, which writing it again would replace. */
const editedSummary = () =>
  db
    .select({ meetingId: meetingSummary.meetingId })
    .from(meetingSummary)
    .where(
      and(eq(meetingSummary.meetingId, meetings.id), isNotNull(meetingSummary.editedByOwnerAt))
    )

/**
 * Writes a meeting's summary again, for the person who recorded it: one that failed, or one that is
 * ready. A ready summary they edited is written over only when they say so, never quietly kept.
 * Not while the meeting is being recorded or summarized, and never one that was imported.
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
        or(
          eq(meetings.status, 'failed'),
          and(eq(meetings.status, 'ready'), replaceEdits ? undefined : notExists(editedSummary()))
        )
      ),
      { replacesEdits: replaceEdits }
    )
    const meeting = await getMeeting(reader, meetingId)
    if (!retried) {
      if (!meeting.isOwner) throw new MeetingNotFoundError()
      if (meeting.status === 'ready' && meeting.editedByOwnerAt)
        throw new OrchestrationError(
          'conflict',
          'You edited this summary. Regenerate again to replace your edits.'
        )
      throw new OrchestrationError('conflict', "This meeting can't be summarized again")
    }
    startSummary(meetingId)
    return meeting
  },
})
