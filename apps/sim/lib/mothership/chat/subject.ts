import type { copilotChats } from '@sim/db/schema'
import { isMeetingChatReadable } from '@/lib/meetings/chat-access'

/**
 * Whether a chat's owner may still read what it is about. An ordinary chat is about nothing that
 * can be taken away, and costs nothing to ask.
 */
export async function isSubjectReadable({
  id,
  type,
  userId,
  organizationId,
}: Pick<
  typeof copilotChats.$inferSelect,
  'id' | 'type' | 'userId' | 'organizationId'
>): Promise<boolean> {
  if (type !== 'meeting') return true
  return organizationId !== null && isMeetingChatReadable({ userId, organizationId }, id)
}
