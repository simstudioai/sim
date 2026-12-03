import { copilotMessages, mothershipInboxTask } from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'

/**
 * The longest an inbox run may take before its email turn is saved, past which an unfinished task
 * is treated as abandoned and its chat's later messages as the owner's own.
 */
const INBOX_RUN_WINDOW = sql.raw(`interval '3 hours'`)

/**
 * Whether the user message at `createdAt` with `messageId` is an inbox email turn, or a forked
 * copy of one (forks keep both). The inbox executor saves the email as the turn's user message,
 * run as the sender or the workspace owner, once its task has started processing and before it
 * completes, so the original lies in the task's chat inside that span. Messages the chat's owner
 * types before the task starts or after it completes are their own and are not matched.
 */
export function isInboxTurn(createdAt: SQL, messageId: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${copilotMessages} im
    JOIN ${mothershipInboxTask} t ON t.chat_id = im.chat_id
    WHERE im.role = 'user' AND im.deleted_at IS NULL
      AND im.created_at = ${createdAt} AND im.message_id = ${messageId}
      AND t.processing_started_at IS NOT NULL
      AND im.created_at >= t.processing_started_at
      AND im.created_at <= coalesce(t.completed_at, t.processing_started_at + ${INBOX_RUN_WINDOW}))`
}
