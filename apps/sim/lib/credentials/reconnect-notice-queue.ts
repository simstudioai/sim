import type { db } from '@sim/db'
import { chunkArray } from '@sim/utils/helpers'
import { enqueueOutboxEvents, MAX_BULK_ENQUEUE_EVENTS } from '@/lib/core/outbox/service'
import {
  CONNECTION_RECONNECT_NOTICE_EVENT,
  type ConnectionReconnectNoticePayload,
} from '@/lib/credentials/reconnect-notice-event'

/** Ids per outbox event, so one event's sends fit well inside the handler's time limit. */
const RECONNECT_NOTICE_IDS_PER_EVENT = 25

/**
 * Queues the reconnect email for connections that just broke. Call it in the transaction that
 * marked them, so the notice is durable exactly when the break is.
 */
export async function enqueueConnectionReconnectNotices(
  executor: Pick<typeof db, 'insert'>,
  notice: ConnectionReconnectNoticePayload
): Promise<void> {
  const payloads = chunkArray(notice.ids, RECONNECT_NOTICE_IDS_PER_EVENT).map(
    (ids): ConnectionReconnectNoticePayload => ({ kind: notice.kind, ids })
  )
  for (const batch of chunkArray(payloads, MAX_BULK_ENQUEUE_EVENTS)) {
    await enqueueOutboxEvents(executor, CONNECTION_RECONNECT_NOTICE_EVENT, batch)
  }
}
