import { db } from '@sim/db'
import { meeting } from '@sim/db/schema'
import type { FileDocTarget } from '@sim/realtime-protocol/file-doc-target'
import { MEETING_DOC_PARTS, type MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import {
  deferOutboxHandler,
  type OutboxHandlerRegistry,
  processOutboxEventById,
} from '@/lib/core/outbox/service'
import {
  MEETING_DOC_RECONCILE_EVENT,
  MEETING_DOC_RETIRE_EVENT,
} from '@/lib/meetings/documents/events'
import { readMeetingDoc } from '@/lib/meetings/documents/store'
import { applyEditToLiveFileDoc, retireLiveFileDoc } from '@/lib/realtime/notify'

const docSchema = z.object({ meetingId: z.string().min(1), part: z.enum(MEETING_DOC_PARTS) })
const reconcileSchema = docSchema.extend({ version: z.number().int().positive() })
const retireSchema = docSchema.extend({
  retiredDocId: z.string().min(1),
  replacementDocId: z.string().min(1),
})

const liveTarget = (meetingId: string, part: MeetingDocPart): FileDocTarget => ({
  owner: { entityType: 'meeting', entityId: meetingId },
  fileId: part,
})

export const meetingDocOutboxHandlers = {
  [MEETING_DOC_RECONCILE_EVENT]: async (payload, { signal }) => {
    const { meetingId, part, version } = reconcileSchema.parse(payload)
    const [open] = await db
      .select({ id: meeting.id })
      .from(meeting)
      .where(and(eq(meeting.id, meetingId), isNull(meeting.deletedAt)))
    const doc = open && (await readMeetingDoc(db, meetingId, part))
    // Written again since: by the editor, which is ahead then, or by a writer with its own event.
    if (doc?.version !== version) return
    const { status } = await applyEditToLiveFileDoc(
      liveTarget(meetingId, part),
      doc.markdown,
      { version },
      signal
    )
    if (status === 'merge-unavailable')
      return deferOutboxHandler('Live document merge slot is temporarily unavailable')
  },
  [MEETING_DOC_RETIRE_EVENT]: async (payload, { signal }) => {
    const { meetingId, part, ...identities } = retireSchema.parse(payload)
    await retireLiveFileDoc({ ...liveTarget(meetingId, part), ...identities }, signal)
  },
} satisfies OutboxHandlerRegistry

/** Delivers a committed event at once rather than on the outbox's next pass, which retries it. */
export const deliverMeetingDocEvent = (eventId: string) =>
  processOutboxEventById(eventId, meetingDocOutboxHandlers)
