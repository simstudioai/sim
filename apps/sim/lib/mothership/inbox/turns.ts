import { copilotMessages, mothershipInboxTask } from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'

/**
 * Whether the user message at `createdAt` with `messageId` is an inbox email turn, or a forked
 * copy of one (forks keep both). The inbox executor saves the email as the turn's user message,
 * run as the sender or the workspace owner, while its task is processing, so the original lies in
 * the task's chat between the task starting and completing. Messages the chat's owner types into
 * that chat afterwards are their own and are not matched.
 */
export function isInboxTurn(createdAt: SQL, messageId: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${copilotMessages} im
    JOIN ${mothershipInboxTask} t ON t.chat_id = im.chat_id
    WHERE im.role = 'user' AND im.deleted_at IS NULL
      AND im.created_at = ${createdAt} AND im.message_id = ${messageId}
      AND im.created_at >= coalesce(t.processing_started_at, t.created_at)
      AND im.created_at <= coalesce(
        t.completed_at, coalesce(t.processing_started_at, t.created_at) + interval '1 hour'))`
}
