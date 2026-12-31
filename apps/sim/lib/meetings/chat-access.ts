import { db } from '@sim/db'
import { copilotChats, meeting } from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { type MeetingActor, readableMeetings } from '@/lib/meetings/access'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'

/**
 * Whether a person may open the meeting a chat is about. Its saved answers quote the meeting, so
 * the chat is theirs to read only as long as the meeting is.
 */
export async function isMeetingChatReadable(actor: MeetingActor, chatId: string): Promise<boolean> {
  const [[readable], enabled] = await Promise.all([
    db
      .select({ id: meeting.id })
      .from(copilotChats)
      .innerJoin(meeting, eq(meeting.id, sql`${copilotChats.config} -> 'meeting' ->> 'id'`))
      .where(and(eq(copilotChats.id, chatId), readableMeetings(actor))),
    isMeetingsEnabled(actor.organizationId),
  ])
  return enabled && readable !== undefined
}
