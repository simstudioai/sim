import { copilotChats, copilotMessages } from '@sim/db/schema'
import { isRecordLike, omit } from '@sim/utils/object'
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { persistedContentBlockSchema } from '@/lib/api/contracts/copilot-messages'
import { assertKnownSizeWithinLimit } from '@/lib/core/utils/stream-limits'
import { notAboutMeeting } from '@/lib/mothership/chat/kind'
import { stripToolResultOutput } from '@/lib/mothership/chat/persisted-message'
import { DATA_DRAIN_LIMITS } from '@/ee/data-drains/lib/limits'
import {
  decodeTimeCursor,
  encodeTimeCursor,
  timeCursorOrderBy,
  timeCursorPredicate,
  timeCursorStabilityBound,
} from '@/ee/data-drains/lib/sources/cursor'
import {
  readBoundedSourcePage,
  workspaceInOrganization,
} from '@/ee/data-drains/lib/sources/helpers'
import type { Cursor, DrainSource, SourcePageInput } from '@/ee/data-drains/lib/types'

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
> & {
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
    const rows = await readBoundedSourcePage({
      table: copilotChats,
      idColumn: copilotChats.id,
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
      measuredValue: sql`json_build_object(${sql.join(
        Object.entries(chatColumns).flatMap(([name, column]) => [
          sql`${name}::text`,
          sql`${column}`,
        ]),
        sql`, `
      )})`,
      read: async (tx, ids) => {
        const metaRows = await tx
          .select(chatColumns)
          .from(copilotChats)
          .where(inArray(copilotChats.id, ids))
          .orderBy(...orderBy)
        const messageCondition = and(
          inArray(copilotMessages.chatId, ids),
          isNull(copilotMessages.deletedAt)
        )
        const transcriptSizes = await tx
          .select({
            chatId: copilotMessages.chatId,
            bytes: sql<number>`sum(octet_length(${copilotMessages.content}::text))`.mapWith(Number),
          })
          .from(copilotMessages)
          .where(messageCondition)
          .groupBy(copilotMessages.chatId)
        const transcriptBytes = new Map(
          transcriptSizes.map((transcript) => [transcript.chatId, transcript.bytes])
        )
        for (const row of metaRows) {
          assertKnownSizeWithinLimit(
            Buffer.byteLength(JSON.stringify({ ...row, messages: [] }), 'utf8') +
              (transcriptBytes.get(row.id) ?? 0),
            DATA_DRAIN_LIMITS.maxRowBytes,
            'Drain chat record'
          )
        }
        const messageRows = await tx
          .select({ chatId: copilotMessages.chatId, content: copilotMessages.content })
          .from(copilotMessages)
          .where(messageCondition)
          .orderBy(
            asc(copilotMessages.chatId),
            sql`${copilotMessages.seq} asc nulls last`,
            asc(copilotMessages.createdAt),
            asc(copilotMessages.id)
          )
        const messagesByChat = new Map<string, unknown[]>()
        for (const message of messageRows) {
          const existing = messagesByChat.get(message.chatId)
          if (existing) existing.push(message.content)
          else messagesByChat.set(message.chatId, [message.content])
        }
        return metaRows.map((row) => ({ ...row, messages: messagesByChat.get(row.id) ?? [] }))
      },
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
