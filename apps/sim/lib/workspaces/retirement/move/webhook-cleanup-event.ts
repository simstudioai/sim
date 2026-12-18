import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'

/** Unsubscribes and deletes the webhook rows a moved workflow left in its old workspace. */
export const MOVED_WEBHOOK_CLEANUP_EVENT = 'workspace.item_move.webhook_cleanup'

/** Attempts the event gets; each row gives up sooner, so a failing row never dead-letters it. */
const MOVED_WEBHOOK_CLEANUP_MAX_ATTEMPTS = 12

interface MovedWebhookCleanupPayload {
  workflowId: string
  /** The workspace the subscriptions were made in, whose secrets resolve them. */
  workspaceId: string
  /** The workflow's owner when they were made. */
  ownerUserId: string
  webhookIds: string[]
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
