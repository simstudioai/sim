import { meeting as meetings } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { loadMeetingReader, ownedMeetings } from '@/lib/meetings/access'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { getMeeting } from '@/lib/meetings/repository'
import { summarizeAgain } from '@/lib/meetings/summary/request'
import { startSummary } from '@/lib/meetings/summary/start'

type RetryContext = OrganizationUseCaseContext<{ organizationId: string; meetingId: string }>

/** Tries a failed summary again, for the person who recorded the meeting. */
export const retryMeetingSummary = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.retrySummary,
  authorizeResource: ({ input }: RetryContext) => requireMeetingsEnabled(input.organizationId),
  async execute({ input: { meetingId }, context }: RetryContext) {
    const reader = await loadMeetingReader(context)
    const retried = await summarizeAgain(
      and(eq(meetings.id, meetingId), eq(meetings.status, 'failed'), ownedMeetings(context))
    )
    const meeting = await getMeeting(reader, meetingId)
    if (!retried) {
      if (!meeting.isOwner) throw new MeetingNotFoundError()
      throw new OrchestrationError('conflict', "This meeting's summary has not failed")
    }
    startSummary(meetingId)
    return meeting
  },
})
