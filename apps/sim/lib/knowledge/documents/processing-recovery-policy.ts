import { document, outboxEvent } from '@sim/db/schema'
import { and, eq, gt, gte, isNotNull, isNull, lt, lte, not, or, sql } from 'drizzle-orm'
import { KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT } from '@/lib/knowledge/documents/processing-events'
import { DOCUMENT_PROCESSING_STALE_THRESHOLD_MS } from '@/lib/knowledge/documents/processing-timeouts.server'
import {
  MAX_PROCESSING_ATTEMPTS,
  QUEUED_DISPATCH_GRACE_MS,
  RECOVERY_WINDOW_MS,
} from '@/lib/knowledge/documents/types'

/** The document's current processing generation is an outbox event not yet delivered. */
function undeliveredProcessingGenerationCondition() {
  return sql`EXISTS (
      SELECT 1 FROM ${outboxEvent}
      WHERE ${outboxEvent.id} = ${document.processingQueueToken}
        AND ${outboxEvent.status} IN ('pending', 'processing')
    )`
}

/**
 * An undelivered dispatch event names this document. An upload enqueues one before any generation
 * is stamped on the row, so the row alone cannot show it is waiting on the outbox.
 */
function undeliveredProcessingDispatchCondition() {
  return sql`EXISTS (
      SELECT 1 FROM ${outboxEvent}
      WHERE ${outboxEvent.eventType} = ${KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT}
        AND ${outboxEvent.status} IN ('pending', 'processing')
        AND ${outboxEvent.payload}->>'documentId' = ${document.id}
    )`
}

/** One eligibility predicate is rechecked under the lifecycle locks before replacing a generation. */
export function documentProcessingRecoveryCondition(
  now: Date,
  retryCutoff = new Date(now.getTime() - RECOVERY_WINDOW_MS)
) {
  const graceCutoff = new Date(now.getTime() - QUEUED_DISPATCH_GRACE_MS)
  const processingCutoff = new Date(now.getTime() - DOCUMENT_PROCESSING_STALE_THRESHOLD_MS)
  return and(
    sql`${document.processingStatus} IN ('pending', 'processing', 'failed')`,
    isNotNull(document.connectorId),
    not(undeliveredProcessingGenerationCondition()),
    isNotNull(document.contentHash),
    isNotNull(document.storageKey),
    eq(document.userExcluded, false),
    isNull(document.archivedAt),
    isNull(document.deletedAt),
    lt(document.processingAttempts, MAX_PROCESSING_ATTEMPTS),
    or(isNull(document.processingRecoveryAfter), lte(document.processingRecoveryAfter, now)),
    gt(document.uploadedAt, retryCutoff),
    or(
      and(
        eq(document.processingStatus, 'failed'),
        sql`COALESCE(${document.processingCompletedAt}, ${document.processingQueuedAt}, ${document.uploadedAt}) < ${sql.param(graceCutoff, document.processingCompletedAt)}`
      ),
      and(
        eq(document.processingStatus, 'pending'),
        sql`COALESCE(${document.processingDeferredUntil}, ${document.processingQueuedAt}, ${document.uploadedAt}) < ${sql.param(graceCutoff, document.processingQueuedAt)}`
      ),
      and(
        eq(document.processingStatus, 'processing'),
        or(isNull(document.processingStartedAt), lt(document.processingStartedAt, processingCutoff))
      )
    )
  )
}

/**
 * Documents whose indexing may still run: queued or deferred within the queue grace, or started
 * within the processing lifetime. Past those, recovery treats the work as dead, so it stops matching
 * here however the row was left.
 */
export function activeDocumentProcessingCondition(now: Date) {
  const queuedCutoff = new Date(now.getTime() - QUEUED_DISPATCH_GRACE_MS)
  const processingCutoff = new Date(now.getTime() - DOCUMENT_PROCESSING_STALE_THRESHOLD_MS)
  return and(
    isNull(document.archivedAt),
    isNull(document.deletedAt),
    eq(document.userExcluded, false),
    or(
      and(
        eq(document.processingStatus, 'pending'),
        sql`COALESCE(${document.processingDeferredUntil}, ${document.processingQueuedAt}, ${document.uploadedAt}) >= ${sql.param(queuedCutoff, document.processingQueuedAt)}`
      ),
      and(
        eq(document.processingStatus, 'processing'),
        gte(document.processingStartedAt, processingCutoff)
      )
    )
  )
}

/**
 * Whether a document still reads `pending` or `processing` although nothing visible can still
 * finish it, so a reader shows it as failed with Retry instead of waiting on it. Selected rather
 * than re-derived on the client because both windows depend on server configuration.
 *
 * - `processing`: started before {@link DOCUMENT_PROCESSING_STALE_THRESHOLD_MS}, or never. Every
 *   Trigger attempt re-stamps `processingStartedAt` when it claims the row
 *   (`processDocumentAsync`), and the task's `maxDuration` is `KB_CONFIG_MAX_DURATION`, while the
 *   threshold is at least 1.5 × that duration × `KB_CONFIG_MAX_ATTEMPTS`
 *   (`resolveStaleProcessingMinutes`), so a live attempt cannot outlast it.
 * - `pending`: past {@link QUEUED_DISPATCH_GRACE_MS}, with no undelivered dispatch event and no
 *   queue generation stamped. A stamped generation means Trigger.dev accepted a run, and the
 *   `knowledge-process-document` trigger sets no `ttl`, so a queued run never expires and nothing
 *   bounds how long it may wait: such a row stays in progress, as it always did.
 */
export function stalledDocumentProcessingSelection(now: Date) {
  const queuedCutoff = new Date(now.getTime() - QUEUED_DISPATCH_GRACE_MS)
  const processingCutoff = new Date(now.getTime() - DOCUMENT_PROCESSING_STALE_THRESHOLD_MS)
  const stalled = or(
    and(
      eq(document.processingStatus, 'processing'),
      or(isNull(document.processingStartedAt), lt(document.processingStartedAt, processingCutoff))
    ),
    and(
      eq(document.processingStatus, 'pending'),
      isNull(document.processingQueueToken),
      sql`COALESCE(${document.processingDeferredUntil}, ${document.processingQueuedAt}, ${document.uploadedAt}) < ${sql.param(queuedCutoff, document.processingQueuedAt)}`,
      not(undeliveredProcessingDispatchCondition())
    )
  )
  return sql<boolean>`COALESCE((${stalled}), false)`
}
