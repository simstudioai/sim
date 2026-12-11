import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { isValidUuid } from '@sim/utils/id'
import { eq, type SQL, sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { ChatPolicy } from '@/lib/mothership/generated/chat-policy'

/** The search and read tools, the only ones a chat full of other people's words may use. */
const SEARCH_TOOLS = ['search_workspace', 'read_document', 'search_people', 'search_experts']

/**
 * What marks a chat as being about one meeting. It is written once, with the chat, and decides
 * what the chat may do and where it appears for as long as the chat exists.
 */
const meetingMarkSchema = z.object({ id: z.string().min(1) })
export type MeetingChatMark = z.output<typeof meetingMarkSchema>

const meetingMark = sql<unknown>`${copilotChats.config}->'meeting'`

/** Chats that do not live on the page of the meeting they are about. */
export function isNotMeetingChat(): SQL {
  return sql`${meetingMark} IS NULL`
}

/** The chats a person finds among their own: no benchmark runs, and none that live on a meeting. */
export function isListedChat(): SQL {
  return sql`(${copilotChats.config}->'benchmark' IS NULL AND ${isNotMeetingChat()})`
}

/** What a mark allows its chat, or null for an ordinary chat. A mark that does not parse throws. */
function policyOf(mark: unknown): ChatPolicy | null {
  if (mark === null || mark === undefined) return null
  const { id } = meetingMarkSchema.parse(mark)
  return {
    tools: SEARCH_TOOLS,
    guidance: ['meeting-notes'],
    references: [{ type: 'meeting', id }],
  }
}

/** The policy of a stored chat, deleted ones included: deleting a chat never widens a run of it. */
export async function loadChatPolicy(chatId: string): Promise<ChatPolicy | null> {
  if (!isValidUuid(chatId)) return null
  const [chat] = await db
    .select({ mark: meetingMark })
    .from(copilotChats)
    .where(eq(copilotChats.id, chatId))
    .limit(1)
  return chat ? policyOf(chat.mark) : null
}

export const TOOL_NOT_ALLOWED_MESSAGE = 'This tool is not available in this chat.'

export function isToolAllowed(policy: ChatPolicy | null | undefined, toolId: string): boolean {
  return !policy || policy.tools.includes(toolId)
}

/**
 * A turn as its chat's policy lets it run: an Assistant turn carrying the policy and nothing that
 * would widen it. A worker too old to know the policy refuses the field, and so the turn.
 */
export function restrictTurn<
  T extends {
    mode?: unknown
    context?: unknown
    assistantImages?: unknown
    integrationCatalog?: unknown
  },
>(policy: ChatPolicy, request: T) {
  const { context, assistantImages, integrationCatalog, ...turn } = request
  if (request.mode !== 'assistant')
    throw new OrchestrationError('validation', 'This chat only answers questions')
  return { ...turn, chatPolicy: policy }
}
