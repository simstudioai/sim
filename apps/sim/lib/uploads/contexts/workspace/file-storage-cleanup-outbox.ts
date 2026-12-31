import type { db } from '@sim/db'
import { outboxEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { describeError } from '@sim/utils/errors'
import { chunkArray } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { and, eq, gt } from 'drizzle-orm'
import {
  enqueueOutboxEvents,
  MAX_BULK_ENQUEUE_EVENTS,
  type OutboxHandler,
  type OutboxHandlerRegistry,
  processOutboxEventById,
} from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT } from '@/lib/uploads/contexts/workspace/file-outbox-events'
import { deleteFile } from '@/lib/uploads/core/storage-service'

const logger = createLogger('WorkspaceFileStorageCleanup')

interface WorkspaceFileStorageCleanupPayload {
  key: string
  context?: 'workspace' | 'project'
}

function parsePayload(payload: unknown): WorkspaceFileStorageCleanupPayload {
  if (!isRecordLike(payload)) {
    throw new Error('Workspace file storage cleanup outbox payload must be an object')
  }
  const key = (payload as Record<string, unknown>).key
  if (typeof key !== 'string' || key.trim().length === 0) {
    throw new Error('Workspace file storage cleanup outbox payload is missing key')
  }
  const context = payload.context
  if (context !== undefined && context !== 'workspace' && context !== 'project') {
    throw new Error('File storage cleanup has an invalid storage context')
  }
  if (key.startsWith('project/') && context !== 'project') {
    throw new Error('Project object cleanup requires its explicit storage context')
  }
  return { key, context }
}

const cleanupWorkspaceFileStorage: OutboxHandler<unknown> = async (rawPayload, context) => {
  const payload = parsePayload(rawPayload)
  context.signal.throwIfAborted()
  try {
    await deleteFile({ key: payload.key, context: payload.context ?? 'workspace' })
  } catch (error) {
    if (describeError(error).code === 'ENOENT') return
    throw error
  }
}

export const workspaceFileStorageCleanupOutboxHandlers = {
  [WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT]: cleanupWorkspaceFileStorage,
} satisfies OutboxHandlerRegistry

/**
 * Enqueues deletion of storage objects inside the transaction that releases them, split into inserts
 * the outbox accepts so a caller can release any number of keys at once.
 */
export async function enqueueWorkspaceFileStorageCleanups(
  executor: Pick<typeof db, 'insert'>,
  keys: readonly string[],
  context?: 'workspace' | 'project',
  options: { availableAt?: Date } = {}
): Promise<string[]> {
  const eventIds: string[] = []
  for (const chunk of chunkArray([...keys], MAX_BULK_ENQUEUE_EVENTS)) {
    eventIds.push(
      ...(await enqueueOutboxEvents(
        executor,
        WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT,
        chunk.map((key): WorkspaceFileStorageCleanupPayload => ({
          key,
          ...(context ? { context } : {}),
        })),
        options
      ))
    )
  }
  return eventIds
}

/**
 * Takes back a cleanup scheduled for later, in the transaction that keeps its object after all.
 *
 * @returns Whether it could: once the cleanup has begun, the object may be gone.
 */
export async function cancelWorkspaceFileStorageCleanupInTx(
  tx: DbTransaction,
  eventId: string
): Promise<boolean> {
  const canceled = await tx
    .delete(outboxEvent)
    .where(
      and(
        eq(outboxEvent.id, eventId),
        eq(outboxEvent.status, 'pending'),
        // One that was begun and put back is pending again, with its object perhaps deleted.
        eq(outboxEvent.attempts, 0),
        gt(outboxEvent.availableAt, new Date())
      )
    )
    .returning({ id: outboxEvent.id })
  return canceled.length > 0
}

/**
 * Attempts newly committed cleanups immediately and never throws: a cleanup that cannot finish now
 * stays in the outbox, whose worker retries it, so the caller's committed write is never failed.
 */
export async function processWorkspaceFileStorageCleanupsNow(
  eventIds: readonly string[],
  logContext: Record<string, unknown>
): Promise<void> {
  for (const eventId of eventIds) {
    try {
      const result = await processOutboxEventById(
        eventId,
        workspaceFileStorageCleanupOutboxHandlers
      )
      if (result !== 'completed') {
        logger.warn('Storage cleanup deferred to outbox retry', { ...logContext, eventId, result })
      }
    } catch (error) {
      logger.warn('Storage cleanup deferred after inline processing error', {
        ...logContext,
        eventId,
        error: describeError(error),
      })
    }
  }
}
