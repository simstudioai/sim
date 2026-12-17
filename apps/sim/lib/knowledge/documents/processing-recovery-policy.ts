import { document, outboxEvent } from '@sim/db/schema'
import { and, eq, gt, gte, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { DOCUMENT_PROCESSING_STALE_THRESHOLD_MS } from '@/lib/knowledge/documents/processing-timeouts.server'
import {
  MAX_PROCESSING_ATTEMPTS,
  QUEUED_DISPATCH_GRACE_MS,
  RECOVERY_WINDOW_MS,
} from '@/lib/knowledge/documents/types'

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
    sql`NOT EXISTS (
      SELECT 1 FROM ${outboxEvent}
      WHERE ${outboxEvent.id} = ${document.processingQueueToken}
        AND ${outboxEvent.status} IN ('pending', 'processing')
    )`,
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
