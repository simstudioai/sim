import { outboxEvent, type webhook } from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'

/** Unsubscribes and deletes the webhook rows a moved workflow left in its old workspace. */
export const MOVED_WEBHOOK_CLEANUP_EVENT = 'workspace.item_move.webhook_cleanup'

/** Attempts the event gets; each row gives up sooner, so a failing row never dead-letters it. */
const MOVED_WEBHOOK_CLEANUP_MAX_ATTEMPTS = 12

/**
 * A moved webhook as the move found it, for when its row is gone before the cleanup runs: deleting
 * the workflow for good takes its webhook rows with it. The provider config keeps its secrets
 * sealed as the column stores them, since the event is stored in plain JSON.
 */
export interface MovedWebhookSnapshot {
  id: string
  provider: string | null
  path: string | null
  routingKey: string | null
  blockId: string | null
  sealedProviderConfig: unknown
}

interface MovedWebhookCleanupPayload {
  workflowId: string
  /** The workspace the subscriptions were made in, whose secrets resolve them. */
  workspaceId: string
  /** The workflow's owner when they were made. */
  ownerUserId: string
  /** Every row the move took. Never shrinks: it is how other cleanups know the move owns them. */
  webhookIds: string[]
  webhooks: MovedWebhookSnapshot[]
}

/** Enqueues the cleanup in the move's transaction, so the rows it names are the move's. */
export async function enqueueMovedWebhookCleanup(
  tx: DbTransaction,
  payload: MovedWebhookCleanupPayload
): Promise<void> {
  await enqueueOutboxEvent(tx, MOVED_WEBHOOK_CLEANUP_EVENT, payload, {
    maxAttempts: MOVED_WEBHOOK_CLEANUP_MAX_ATTEMPTS,
  })
}

/**
 * Rows of `table` no move owns: none named by a move's cleanup, which unsubscribes them in the
 * workspace that made them. Completed events of this type are kept, so the ownership lasts after
 * the cleanup has given up on a row.
 */
export function notOwnedByMove(table: typeof webhook): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM ${outboxEvent}
    WHERE ${outboxEvent.eventType} = ${MOVED_WEBHOOK_CLEANUP_EVENT}
      AND ${outboxEvent.payload}::jsonb ->> 'workflowId' = ${table.workflowId}
      AND ${outboxEvent.payload}::jsonb -> 'webhookIds' ? ${table.id})`
}
