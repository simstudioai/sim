import { copilotChats } from '@sim/db/schema'
import { inArray, ne, type SQL } from 'drizzle-orm'

type ChatType = typeof copilotChats.$inferSelect.type

/**
 * Chats held with Sim, rather than in a workflow's editor: the person's own, and those about one
 * meeting. A meeting's chat is its own type so that whatever asks only for `mothership` chats
 * (every list, and any Sim too old to know what it may do) leaves it alone.
 */
const CONVERSATION_TYPES = ['mothership', 'meeting'] as const satisfies readonly ChatType[]

export function isConversation(type: ChatType): boolean {
  return CONVERSATION_TYPES.some((conversation) => conversation === type)
}

export function conversations(): SQL {
  return inArray(copilotChats.type, [...CONVERSATION_TYPES])
}

/** For what reads chats of every type and must not show one that can quote a private meeting. */
export function notAboutMeeting(): SQL {
  return ne(copilotChats.type, 'meeting')
}
