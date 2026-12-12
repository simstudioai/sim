import { db } from '@sim/db'
import { copilotChats, meeting, meetingChat } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import { holdMembership, type MeetingActor, readableMeetings } from '@/lib/meetings/access'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { createOrganizationChatRecord } from '@/lib/mothership/chat/organization-chats'

/**
 * The person's own chat about a meeting they may open, created the first time they ask and again
 * if they deleted it. Asking twice at once makes one chat.
 */
export async function openMeetingChat(actor: MeetingActor, meetingId: string): Promise<string> {
  const { userId } = actor
  return db.transaction(async (tx) => {
    await holdMembership(tx, actor)
    await acquireAdvisoryXactLock(tx, 'meeting_chat', `meeting-chat:${meetingId}:${userId}`)
    const [found] = await tx
      .select({ chatId: copilotChats.id })
      .from(meeting)
      .leftJoin(
        meetingChat,
        and(eq(meetingChat.meetingId, meeting.id), eq(meetingChat.userId, userId))
      )
      .leftJoin(
        copilotChats,
        and(eq(copilotChats.id, meetingChat.chatId), isNull(copilotChats.deletedAt))
      )
      .where(and(eq(meeting.id, meetingId), readableMeetings(actor)))
      .for('key share', { of: meeting })
    if (!found) throw new MeetingNotFoundError()
    if (found.chatId) return found.chatId
    const { id: chatId } = await createOrganizationChatRecord(
      actor,
      'assistant',
      { meeting: { id: meetingId } },
      tx
    )
    await tx
      .insert(meetingChat)
      .values({ meetingId, userId, chatId })
      .onConflictDoUpdate({
        target: [meetingChat.meetingId, meetingChat.userId],
        set: { chatId, createdAt: new Date() },
      })
    return chatId
  })
}
