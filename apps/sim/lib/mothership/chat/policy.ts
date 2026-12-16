import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { isValidUuid } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { ChatPolicy } from '@/lib/mothership/generated/chat-policy'

/** The search and read tools, the only ones a chat full of other people's words may use. */
const SEARCH_TOOLS = ['search_workspace', 'read_document', 'search_people', 'search_experts']

/** Names the meeting a chat is about, written once, with the chat. */
const meetingMarkSchema = z.object({ id: z.string().min(1) })
export type MeetingChatMark = z.output<typeof meetingMarkSchema>

/** What a chat may do, or null for an ordinary chat. One about a meeting it does not name throws. */
export function chatPolicyOf({ type, mark }: { type: string; mark: unknown }): ChatPolicy | null {
  if (type !== 'meeting' && mark == null) return null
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
    .select({ type: copilotChats.type, mark: sql<unknown>`${copilotChats.config}->'meeting'` })
    .from(copilotChats)
    .where(eq(copilotChats.id, chatId))
    .limit(1)
  return chat ? chatPolicyOf(chat) : null
}

export const TOOL_NOT_ALLOWED_MESSAGE = 'This tool is not available in this chat.'

/**
 * Whether a tool may run in a chat. A context that does not know its chat's policy is not taken to
 * mean there is none: the chat is read.
 */
export async function isToolAllowed(
  toolId: string,
  { chatPolicy, chatId }: { chatPolicy?: ChatPolicy | null; chatId?: string }
): Promise<boolean> {
  const policy =
    chatPolicy === undefined && chatId ? await loadChatPolicy(chatId) : (chatPolicy ?? null)
  return policy === null || policy.tools.includes(toolId)
}

/**
 * Refuses a turn a restricted chat may not take: anything but an Assistant question, or one that
 * brings attachments or context of its own.
 */
export function checkTurn(turn: { mode?: unknown; attachments?: number }): void {
  if (turn.mode !== 'assistant' || turn.attachments)
    throw new OrchestrationError(
      'validation',
      'This chat only answers questions, without attachments or context.'
    )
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
  checkTurn({ mode: request.mode })
  return { ...turn, chatPolicy: policy }
}
