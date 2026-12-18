import { workspaceFileCollabState, workspaceFiles } from '@sim/db/schema'
import { isRecordLike } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { and, eq, inArray } from 'drizzle-orm'
import { rotateCollabDocInTx } from '@/lib/collab-doc/state'
import {
  enqueueOutboxEvent,
  type OutboxHandlerRegistry,
  processOutboxEventById,
} from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { PROJECT_FILE_DOCUMENT_RETIRE_EVENT } from '@/lib/projects/files/outbox-events'
import { retireLiveFileDoc } from '@/lib/realtime/notify'

interface ProjectDocumentRetirement {
  projectId: string
  fileId: string
  retiredDocId: string
  replacementDocId: string
}

/**
 * The files among `fileIds` that have cached document history, in code-unit order, read in one
 * query. The caller holds the files' row locks, so no seed can add history before it commits.
 */
export async function listProjectFileDocIdsInTx(
  tx: DbTransaction,
  fileIds: readonly string[]
): Promise<string[]> {
  if (!fileIds.length) return []
  const rows = await tx
    .select({ fileId: workspaceFileCollabState.fileId })
    .from(workspaceFileCollabState)
    .where(inArray(workspaceFileCollabState.fileId, [...new Set(fileIds)]))
  return rows.map((row) => row.fileId).sort(compareStrings)
}

/** Archive and restore retire the cached history atomically with the file lifecycle mutation. */
export async function rotateProjectFileDocInTx(
  tx: DbTransaction,
  target: { projectId: string; fileId: string }
): Promise<{ outboxEventId: string } | null> {
  const [file] = await tx
    .select({ id: workspaceFiles.id })
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.id, target.fileId),
        eq(workspaceFiles.projectId, target.projectId),
        eq(workspaceFiles.context, 'project')
      )
    )
    .for('update')
    .limit(1)
  if (!file) throw new Error('Project document lifecycle target does not match its owner')
  const rotated = await rotateCollabDocInTx(tx, target.fileId)
  if (!rotated) return null
  const payload: ProjectDocumentRetirement = { ...target, ...rotated }
  return {
    outboxEventId: await enqueueOutboxEvent(tx, PROJECT_FILE_DOCUMENT_RETIRE_EVENT, payload),
  }
}

export const projectFileDocumentOutboxHandlers = {
  [PROJECT_FILE_DOCUMENT_RETIRE_EVENT]: async (payload, context) => {
    if (
      !isRecordLike(payload) ||
      typeof payload.projectId !== 'string' ||
      !payload.projectId ||
      typeof payload.fileId !== 'string' ||
      !payload.fileId ||
      typeof payload.retiredDocId !== 'string' ||
      !payload.retiredDocId ||
      typeof payload.replacementDocId !== 'string' ||
      !payload.replacementDocId
    )
      throw new Error('Invalid Project document retirement')
    context.signal.throwIfAborted()
    await retireLiveFileDoc(
      {
        owner: { entityType: 'project', entityId: payload.projectId },
        fileId: payload.fileId,
        retiredDocId: payload.retiredDocId,
        replacementDocId: payload.replacementDocId,
      },
      context.signal
    )
  },
} satisfies OutboxHandlerRegistry

/** Attempt committed retirement immediately; the durable worker retries unavailable relays. */
export function processProjectFileDocRetirementNow(eventId: string) {
  return processOutboxEventById(eventId, projectFileDocumentOutboxHandlers)
}
