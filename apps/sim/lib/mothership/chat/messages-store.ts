import { db } from '@sim/db'
import { copilotChats, copilotMessages } from '@sim/db/schema'
import { and, asc, desc, eq, isNull, not, type SQL, sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import {
  displayContentOf,
  type PersistedMessage,
  stripToolResultOutput,
} from '@/lib/mothership/chat/persisted-message'

/**
 * Keep the first occurrence of each message id. A single `INSERT ... ON
 * CONFLICT` cannot touch the same conflict target twice, so a repeated id
 * would otherwise throw.
 */
function dedupeById(messages: PersistedMessage[]): PersistedMessage[] {
  const seen = new Set<string>()
  const out: PersistedMessage[] = []
  for (const m of messages) {
    if (seen.has(m.id)) continue
    seen.add(m.id)
    out.push(m)
  }
  return out
}

function toRow(
  chatId: string,
  message: PersistedMessage,
  seq: number,
  options?: { chatModel?: string | null; streamId?: string | null }
): typeof copilotMessages.$inferInsert {
  const ts = new Date(message.timestamp)
  const { streamId, ...storedMessage } = message
  const content = stripToolResultOutput(storedMessage)
  return {
    chatId,
    messageId: message.id,
    role: message.role,
    content,
    displayContent: displayContentOf(content),
    seq,
    model: options?.chatModel ?? null,
    streamId: options?.streamId ?? streamId ?? null,
    createdAt: ts,
    updatedAt: ts,
  }
}

/**
 * Append messages to the `copilot_messages` table — the sole store for chat
 * transcripts. Throws on failure (a swallowed write would lose messages).
 * Pass `executor` to enlist the write in an existing transaction.
 *
 * `seq` is `MAX(seq) + index`, computed in JS. The read-then-insert is
 * non-atomic, but per-chat appends are serialized by the pending-stream lock
 * and the `seq, created_at, id` read order breaks any residual tie.
 */
export async function appendCopilotChatMessages(
  chatId: string,
  messages: PersistedMessage[],
  options?: { chatModel?: string | null; streamId?: string | null },
  executor: DbOrTx = db
): Promise<void> {
  if (messages.length === 0) return
  const deduped = dedupeById(messages)
  const [maxRow] = await executor
    .select({ maxSeq: sql<number | null>`max(${copilotMessages.seq})` })
    .from(copilotMessages)
    .where(eq(copilotMessages.chatId, chatId))
  const base = (maxRow?.maxSeq ?? -1) + 1
  await executor
    .insert(copilotMessages)
    .values(deduped.map((m, i) => toRow(chatId, m, base + i, options)))
    .onConflictDoUpdate({
      target: [copilotMessages.chatId, copilotMessages.messageId],
      set: {
        content: sql`excluded.content`,
        displayContent: sql`excluded.display_content`,
        role: sql`excluded.role`,
        model: sql`COALESCE(excluded.model, ${copilotMessages.model})`,
        streamId: sql`COALESCE(excluded.stream_id, ${copilotMessages.streamId})`,
        seq: sql`COALESCE(${copilotMessages.seq}, excluded.seq)`,
        updatedAt: sql`now()`,
      },
    })
}

/** `startsTurn` (turn-start.ts) for the `copilot_messages` row a query names `row`. */
export function startsTurnSql(row: SQL): SQL {
  return sql`(${row}.role = 'user' AND coalesce(${row}.stream_id, ${row}.message_id) = ${row}.message_id)`
}

/**
 * Whether `messageId` is a steer a run of the chat applied: only an applied steer is stored as a
 * user row under another run's stream (`storeAppliedSteer`). A turn sent under that id must be
 * refused before anything is written, or its upsert would move the steer's row to itself.
 */
export async function isAppliedSteer(
  chatId: string,
  messageId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  const [row] = await executor
    .select({ id: copilotMessages.id })
    .from(copilotMessages)
    .where(
      and(
        eq(copilotMessages.chatId, chatId),
        eq(copilotMessages.messageId, messageId),
        eq(copilotMessages.role, 'user'),
        not(startsTurnSql(sql`copilot_messages`))
      )
    )
    .limit(1)
  return row !== undefined
}

/**
 * Stores a steer run `streamId` applied, as a user message of that turn, under the chat row lock
 * `finalizeAssistantTurn` and turn admission take, so no reply or later turn is reordered:
 * - the run's reply is stored: the steer takes the reply's `seq`, just before it;
 * - the run is still the chat's turn with no reply: the steer is appended;
 * - otherwise (a later turn holds the chat, or the turn ended with no reply): the steer takes the
 *   `seq` of the run's last user message, just after it, so it stays ahead of any later turn.
 * Within a `seq`, `created_at` keeps steers in the order they were sent (their stash time). A row
 * already stored under the steer's id is kept as it is. Returns whether the steer is stored.
 */
export async function storeAppliedSteer(
  chatId: string,
  streamId: string,
  steer: PersistedMessage
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [chat] = await tx
      .select({ conversationId: copilotChats.conversationId })
      .from(copilotChats)
      .where(eq(copilotChats.id, chatId))
      .for('update')
      .limit(1)
    if (!chat) return false
    const runRows = (role: 'user' | 'assistant') =>
      and(
        eq(copilotMessages.chatId, chatId),
        eq(copilotMessages.streamId, streamId),
        eq(copilotMessages.role, role),
        isNull(copilotMessages.deletedAt),
        sql`${copilotMessages.seq} IS NOT NULL`
      )
    const sentAt = new Date(steer.timestamp)
    const at = (seq: number, createdAt: Date) => ({
      ...toRow(chatId, steer, seq, { streamId }),
      createdAt,
      updatedAt: createdAt,
    })
    let row: typeof copilotMessages.$inferInsert | undefined
    const [reply] = await tx
      .select({ seq: copilotMessages.seq, createdAt: copilotMessages.createdAt })
      .from(copilotMessages)
      .where(runRows('assistant'))
      .orderBy(asc(copilotMessages.seq), asc(copilotMessages.createdAt))
      .limit(1)
    if (reply && reply.seq !== null) {
      const justBefore = reply.createdAt.getTime() - 1
      row = at(reply.seq, new Date(Math.min(sentAt.getTime(), justBefore)))
    } else if (chat.conversationId === streamId) {
      const [maxRow] = await tx
        .select({ maxSeq: sql<number | null>`max(${copilotMessages.seq})` })
        .from(copilotMessages)
        .where(eq(copilotMessages.chatId, chatId))
      row = toRow(chatId, steer, (maxRow?.maxSeq ?? -1) + 1, { streamId })
    } else {
      const [last] = await tx
        .select({ seq: copilotMessages.seq, createdAt: copilotMessages.createdAt })
        .from(copilotMessages)
        .where(runRows('user'))
        .orderBy(desc(copilotMessages.seq), desc(copilotMessages.createdAt))
        .limit(1)
      if (last && last.seq !== null) {
        const justAfter = last.createdAt.getTime() + 1
        row = at(last.seq, new Date(Math.max(sentAt.getTime(), justAfter)))
      }
    }
    if (!row) return false
    const inserted = await tx
      .insert(copilotMessages)
      .values(row)
      .onConflictDoNothing({ target: [copilotMessages.chatId, copilotMessages.messageId] })
      .returning({ id: copilotMessages.id })
    return inserted.length > 0
  })
}

/**
 * Persist one completed turn — the user message and the assistant reply — into
 * a chat's transcript, bumping the chat's `updatedAt` so it sorts by recency.
 *
 * Headless callers need this because the orchestrator never writes messages:
 * the interactive web surface persists them from its own client store, so a
 * turn run without that surface would leave a chat that opens to nothing.
 *
 * Both messages are written in a single transaction, so a failure leaves the
 * transcript untouched rather than showing a question with no answer.
 *
 * The chat row is claimed under the same liveness predicate the accessible-chat
 * loaders use, so a chat soft-deleted while the turn was running receives
 * nothing: the update matches no row and the transaction returns having written
 * neither the transcript nor the recency bump. Dropping the turn is right here
 * because the user deleted the conversation after asking — resurrecting it with
 * a reply would undo that deletion, and the caller still has its reply in the
 * response. Throws on a write failure.
 *
 * `scope.workspaceId` confines the write to a chat in that workspace; a chat
 * elsewhere receives nothing, exactly like a deleted one.
 */
export async function persistCopilotChatTurn(
  chatId: string,
  messages: PersistedMessage[],
  scope?: { workspaceId: string }
): Promise<void> {
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(copilotChats)
      .set({ updatedAt: new Date() })
      .where(
        and(
          eq(copilotChats.id, chatId),
          isNull(copilotChats.deletedAt),
          ...(scope ? [eq(copilotChats.workspaceId, scope.workspaceId)] : [])
        )
      )
      .returning({ model: copilotChats.model })
    if (!updated) return
    await appendCopilotChatMessages(chatId, messages, { chatModel: updated.model ?? null }, tx)
  })
}
