import { copilotChats, copilotMessages } from '@sim/db/schema'
import { isRecordLike, omit } from '@sim/utils/object'
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { persistedContentBlockSchema } from '@/lib/api/contracts/copilot-messages'
import { notAboutMeeting } from '@/lib/mothership/chat/kind'
import { stripToolResultOutput } from '@/lib/mothership/chat/persisted-message'
import { DATA_DRAIN_LIMITS } from '@/ee/data-drains/lib/limits'
import { jsonBytes } from '@/ee/data-drains/lib/reduced-record'
import {
  decodeTimeCursor,
  encodeTimeCursor,
  timeCursorOrderBy,
  timeCursorPredicate,
  timeCursorStabilityBound,
} from '@/ee/data-drains/lib/sources/cursor'
import {
  inSourceSnapshot,
  readBoundedRows,
  type SourceTransaction,
  workspaceInOrganization,
} from '@/ee/data-drains/lib/sources/helpers'
import type { Cursor, DrainRow, DrainSource, SourcePageInput } from '@/ee/data-drains/lib/types'

/**
 * The transcript no longer lives on `copilot_chats.messages` — it is assembled
 * per page from the normalized `copilot_messages` table, so `messages` is the
 * ordered list of message `content` objects rather than the DB column.
 *
 * A chat about a meeting can quote what only its participants may read, so it is never exported.
 *
 * External conversation bindings are internal routing metadata and are not
 * exported.
 */
type CopilotChatRow = Omit<
  typeof copilotChats.$inferSelect,
  'memorySpaceId' | 'messages' | 'externalConversationKey' | 'externalConversationMetadata'
> &
  DrainRow & {
    messages: unknown[]
  }

/** Chat metadata columns, excluding the legacy `messages` JSONB. */
const chatColumns = {
  id: copilotChats.id,
  userId: copilotChats.userId,
  workflowId: copilotChats.workflowId,
  workspaceId: copilotChats.workspaceId,
  organizationId: copilotChats.organizationId,
  type: copilotChats.type,
  title: copilotChats.title,
  model: copilotChats.model,
  conversationId: copilotChats.conversationId,
  previewYaml: copilotChats.previewYaml,
  config: copilotChats.config,
  resources: copilotChats.resources,
  lastSeenAt: copilotChats.lastSeenAt,
  autoAllowedTools: copilotChats.autoAllowedTools,
  pinned: copilotChats.pinned,
  deletedAt: copilotChats.deletedAt,
  createdAt: copilotChats.createdAt,
  updatedAt: copilotChats.updatedAt,
} as const

type CopilotChatMetadata = Omit<CopilotChatRow, 'messages'>

/** Adds each chat's transcript, or names `messages` in `truncatedFields` when it does not fit. */
async function withTranscripts(
  tx: SourceTransaction,
  chats: CopilotChatMetadata[]
): Promise<CopilotChatRow[]> {
  if (chats.length === 0) return []
  const transcriptSizes = await tx
    .select({
      chatId: copilotMessages.chatId,
      bytes: sql<number>`sum(octet_length(${copilotMessages.content}::text))`.mapWith(Number),
    })
    .from(copilotMessages)
    .where(
      and(
        inArray(
          copilotMessages.chatId,
          chats.map((chat) => chat.id)
        ),
        isNull(copilotMessages.deletedAt)
      )
    )
    .groupBy(copilotMessages.chatId)
  const oversized = new Set<string>()
  const transcriptBytes = new Map(transcriptSizes.map(({ chatId, bytes }) => [chatId, bytes]))
  for (const chat of chats) {
    const bytes = jsonBytes({ ...chat, messages: [] }) + (transcriptBytes.get(chat.id) ?? 0)
    if (bytes > DATA_DRAIN_LIMITS.maxRowBytes) oversized.add(chat.id)
  }
  const messagesByChat = new Map<string, unknown[]>()
  const readableIds = chats.map((chat) => chat.id).filter((id) => !oversized.has(id))
  if (readableIds.length > 0) {
    const messageRows = await tx
      .select({ chatId: copilotMessages.chatId, content: copilotMessages.content })
      .from(copilotMessages)
      .where(and(inArray(copilotMessages.chatId, readableIds), isNull(copilotMessages.deletedAt)))
      .orderBy(
        asc(copilotMessages.chatId),
        sql`${copilotMessages.seq} asc nulls last`,
        asc(copilotMessages.createdAt),
        asc(copilotMessages.id)
      )
    for (const message of messageRows) {
      const existing = messagesByChat.get(message.chatId)
      if (existing) existing.push(message.content)
      else messagesByChat.set(message.chatId, [message.content])
    }
  }
  return chats.map((chat) => ({
    ...chat,
    messages: messagesByChat.get(chat.id) ?? [],
    ...(oversized.has(chat.id)
      ? { truncatedFields: [...(chat.truncatedFields ?? []), 'messages'] }
      : {}),
  }))
}

/**
 * Cursor is `createdAt` (immutable) but rows themselves are mutable —
 * `messages`, `title`, `lastSeenAt`, etc. are updated in-place over the chat's
 * lifetime. This means a chat exported once will not be re-exported when its
 * messages change. Consumers who need the latest state should periodically
 * full-refresh from a separate snapshot job; drains are append-mostly by
 * design and `data-drains` is not a CDC pipeline.
 */
async function* pages(input: SourcePageInput): AsyncIterable<CopilotChatRow[]> {
  let cursor = decodeTimeCursor(input.cursor)
  while (!input.signal.aborted) {
    const cursorClause = timeCursorPredicate(copilotChats.createdAt, copilotChats.id, cursor)
    const orderBy = timeCursorOrderBy(copilotChats.createdAt, copilotChats.id)
    const rows = await inSourceSnapshot(async (tx) => {
      const chats = await readBoundedRows(tx, {
        table: copilotChats,
        idColumn: copilotChats.id,
        columns: chatColumns,
        condition: and(
          or(
            workspaceInOrganization(copilotChats.workspaceId, input.organizationId),
            and(
              isNull(copilotChats.workspaceId),
              eq(copilotChats.organizationId, input.organizationId)
            )
          ),
          notAboutMeeting(),
          timeCursorStabilityBound(copilotChats.createdAt),
          cursorClause
        ),
        orderBy,
        chunkSize: input.chunkSize,
        read: (tx, ids) =>
          tx.select(chatColumns).from(copilotChats).where(inArray(copilotChats.id, ids)),
      })
      return withTranscripts(tx, chats)
    })
    if (rows.length === 0) return
    yield rows
    const last = rows[rows.length - 1]
    cursor = { ts: last.createdAt.toISOString(), id: last.id }
    if (rows.length < Math.min(input.chunkSize, DATA_DRAIN_LIMITS.pageRows)) return
  }
}

/** A message written before content blocks keeps its tool calls in a top-level `toolCalls` list. */
function projectLegacyToolCall(call: unknown): unknown {
  if (!isRecordLike(call) || call.name !== 'remember') return call
  return {
    name: 'remember',
    ...(typeof call.id === 'string' ? { id: call.id } : {}),
    ...(typeof call.status === 'string' ? { status: call.status } : {}),
  }
}

/** Tool payloads can contain private notes even when their mutation failed or targeted a shared note. */
function projectExportMessage(message: unknown): unknown {
  if (!isRecordLike(message)) return message
  const projected = Array.isArray(message.toolCalls)
    ? { ...message, toolCalls: message.toolCalls.map(projectLegacyToolCall) }
    : message
  if (!Array.isArray(projected.contentBlocks)) return projected
  return {
    ...projected,
    contentBlocks: projected.contentBlocks.map((block: unknown) => {
      if (!isRecordLike(block) || !isRecordLike(block.toolCall)) return block
      if (block.toolCall.name !== 'remember') {
        if (!isRecordLike(block.toolCall.result) || !('output' in block.toolCall.result))
          return block
        const parsed = persistedContentBlockSchema.safeParse(block)
        if (!parsed.success) return { ...block, toolCall: omit(block.toolCall, ['result']) }
        const projected = stripToolResultOutput({ contentBlocks: [parsed.data] }).contentBlocks[0]
        return { ...block, toolCall: { ...block.toolCall, result: projected.toolCall?.result } }
      }
      return {
        type: 'tool',
        toolCall: {
          name: 'remember',
          ...(typeof block.toolCall.id === 'string' ? { id: block.toolCall.id } : {}),
          ...(typeof block.toolCall.state === 'string' ? { state: block.toolCall.state } : {}),
        },
      }
    }),
  }
}

export const copilotChatsSource: DrainSource<CopilotChatRow> = {
  type: 'copilot_chats',
  displayName: 'Chats',
  pages,
  serialize(row) {
    return {
      id: row.id,
      userId: row.userId,
      workflowId: row.workflowId,
      workspaceId: row.workspaceId,
      type: row.type,
      title: row.title,
      messages: row.messages.map(projectExportMessage),
      model: row.model,
      conversationId: row.conversationId,
      previewYaml: row.previewYaml,
      config: row.config,
      resources: row.resources,
      lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
      deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }
  },
  cursorAfter(row): Cursor {
    return encodeTimeCursor({ ts: row.createdAt.toISOString(), id: row.id })
  },
}
