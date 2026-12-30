import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { recordUseCaseAuditTx } from '@/lib/core/application/authorized-workspace-use-case'
import type { DbTransaction } from '@/lib/db/types'
import { loadMeetingReader } from '@/lib/meetings/access'
import {
  type MeetingInput,
  type OrganizationInput,
  requireEnabled,
} from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import {
  type CalendarEventReference,
  findStartingEvent,
  listNearbyEvents,
  listUpcomingEvents,
  readNearbyEvent,
} from '@/lib/meetings/calendar/events'
import { linkEvent, readLinkableMeeting, unlinkEvent } from '@/lib/meetings/calendar/link'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import type { Recording } from '@/lib/meetings/recording'
import { getMeeting } from '@/lib/meetings/repository'

type AuditedLink = 'linked' | 'linked_at_start' | 'unlinked'

const LINK_AUDITS: Record<AuditedLink, { linked: boolean; description: string }> = {
  linked: { linked: true, description: 'Linked a meeting to a calendar event' },
  linked_at_start: {
    linked: true,
    description: 'Linked a meeting to a calendar event automatically when recording started',
  },
  unlinked: { linked: false, description: 'Unlinked a meeting from its calendar event' },
}

/** Leaves out the event, as sharing does the title: admins read the audit log but not meetings. */
function auditLink(
  tx: DbTransaction,
  { principal, request, input }: OrganizationUseCaseContext<OrganizationInput>,
  meetingId: string,
  audited: AuditedLink
): Promise<void> {
  const { linked, description } = LINK_AUDITS[audited]
  return recordUseCaseAuditTx(
    tx,
    {
      operation: linked
        ? meetingOperations.linkCalendarEvent
        : meetingOperations.unlinkCalendarEvent,
      organizationId: input.organizationId,
      principal,
      request,
    },
    {
      action: linked
        ? AuditAction.MEETING_CALENDAR_EVENT_LINKED
        : AuditAction.MEETING_CALENDAR_EVENT_UNLINKED,
      resourceType: AuditResourceType.MEETING,
      resourceId: meetingId,
      description,
    }
  )
}

export const listMeetingCalendarEvents = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.listCalendarEvents,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput>) {
    return listNearbyEvents(context, await readLinkableMeeting(context, input.meetingId))
  },
})

export const listUpcomingCalendarEvents = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.listUpcomingCalendarEvents,
  authorizeResource: requireEnabled,
  async execute({ context }: OrganizationUseCaseContext<OrganizationInput>) {
    return listUpcomingEvents(context, new Date())
  },
})

export const linkMeetingCalendarEvent = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.linkCalendarEvent,
  authorizeResource: requireEnabled,
  async execute(call: OrganizationUseCaseContext<MeetingInput & CalendarEventReference>) {
    const { input, context } = call
    const { meetingId, provider } = input
    const meeting = await readLinkableMeeting(context, meetingId)
    const event = await readNearbyEvent(context, meeting, input)
    await linkEvent(context, meetingId, { provider, event }, (tx) =>
      auditLink(tx, call, meetingId, 'linked')
    )
    return getMeeting(await loadMeetingReader(context), meetingId)
  },
})

export const unlinkMeetingCalendarEvent = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.unlinkCalendarEvent,
  authorizeResource: requireEnabled,
  async execute(call: OrganizationUseCaseContext<MeetingInput>) {
    const { input, context } = call
    await unlinkEvent(context, input.meetingId, (tx) =>
      auditLink(tx, call, input.meetingId, 'unlinked')
    )
    return getMeeting(await loadMeetingReader(context), input.meetingId)
  },
})

/**
 * Links a recording just started to the event it is of, as its owner would have, unless they
 * linked one first: the one `offered` names, where the recorder offered to record it. Runs once the
 * start has committed, so it never holds the start up.
 */
export async function linkStartingEvent(
  call: OrganizationUseCaseContext<OrganizationInput>,
  started: Pick<Recording, 'id' | 'startedAt'>,
  offered?: CalendarEventReference
): Promise<void> {
  const event = await findStartingEvent(call.context, started.startedAt, offered)
  if (!event) return
  try {
    await linkEvent(
      call.context,
      started.id,
      { provider: event.provider, event, keepsLinked: true },
      (tx) => auditLink(tx, call, started.id, 'linked_at_start')
    )
  } catch (error) {
    // Deleted while its calendars were being read.
    if (!(error instanceof MeetingNotFoundError)) throw error
  }
}
