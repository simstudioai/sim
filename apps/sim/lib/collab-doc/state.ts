import { createHash } from 'crypto'
import { db } from '@sim/db'
import { meetingDocState, workspaceFileCollabState, workspaceFiles } from '@sim/db/schema'
import { FILE_DOC_SEED } from '@sim/realtime-protocol/file-doc'
import type { MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { generateId } from '@sim/utils/id'
import { and, eq, isNull, type SQL, sql } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import * as Y from 'yjs'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

/** Matches the decoded size of the persist endpoint's 16 MiB base64 snapshot limit. */
export const MAX_COLLAB_DOC_STATE_BYTES = 12 * 1024 * 1024

/**
 * Body cap of the relay's persist routes: a base64-encoded maximum snapshot plus 1 MiB for its JSON
 * envelope (17 MiB). Both routes bypass the proxy, whose 10 MB buffer would truncate it.
 */
export const MAX_COLLAB_DOC_PERSIST_BODY_BYTES =
  Math.ceil(MAX_COLLAB_DOC_STATE_BYTES / 3) * 4 + 1024 * 1024

/** Reject oversized snapshots before copying, decoding, or writing them. */
export function assertCollabDocStateSize(docState: Uint8Array): void {
  if (docState.byteLength > MAX_COLLAB_DOC_STATE_BYTES) {
    throw new RangeError('Collaborative document state exceeds the 12 MiB limit')
  }
}

/** SHA-256 freshness tag for the exact durable markdown bytes. */
export function hashMarkdown(markdown: Buffer): string {
  return createHash('sha256').update(markdown).digest('hex')
}

/** Both the projected markdown and the complete binary history identify a cached revision. */
interface CollabDocStateToken {
  sourceHash: string
  stateHash: string
}

/** The binary document is authoritative for CRDT identity, including deleted content history. */
export interface CachedCollabDocState extends CollabDocStateToken {
  docState: Uint8Array
}

/** A snapshot prepared against an exact cached revision, or an observed absent cache row. */
export interface PreparedCollabDocState {
  docState: Uint8Array
  sourceHash: string
  expectedState: CollabDocStateToken | null
}

/** A different writer has replaced the cached revision used to prepare this snapshot. */
export class CollabDocStateConflictError extends Error {
  constructor(fileId: string) {
    super(`Collaborative document state changed for file ${fileId}`)
    this.name = 'CollabDocStateConflictError'
  }
}

/** One document's row in the table that keeps the histories of its kind. */
export interface CollabDocHistory {
  /** Names the document in an error. */
  documentId: string
  table: PgTable & { docState: PgColumn; sourceHash: PgColumn }
  key: Record<string, string>
  keyColumns: PgColumn[]
  row: SQL | undefined
}

const fileHistory = (fileId: string): CollabDocHistory => ({
  documentId: fileId,
  table: workspaceFileCollabState,
  key: { fileId },
  keyColumns: [workspaceFileCollabState.fileId],
  row: eq(workspaceFileCollabState.fileId, fileId),
})

export const meetingDocHistory = (meetingId: string, part: MeetingDocPart): CollabDocHistory => ({
  documentId: `${meetingId}/${part}`,
  table: meetingDocState,
  key: { meetingId, part },
  keyColumns: [meetingDocState.meetingId, meetingDocState.part],
  row: and(eq(meetingDocState.meetingId, meetingId), eq(meetingDocState.part, part)),
})

const toHistory = (document: string | CollabDocHistory): CollabDocHistory =>
  typeof document === 'string' ? fileHistory(document) : document

/**
 * Load the existing binary without mistaking an oversized state or a database failure for absence.
 * CASE bounds both the transferred binary and the hash work before either is materialized. A file
 * is named by its id, and any other document by its {@link CollabDocHistory}.
 */
export async function loadCollabDocState(
  document: string | CollabDocHistory,
  options?: { maxBytes: number },
  executor: DbOrTx = db
): Promise<CachedCollabDocState | null> {
  const { table, row: isDocument } = toHistory(document)
  const maxBytes = Math.min(
    options?.maxBytes ?? MAX_COLLAB_DOC_STATE_BYTES,
    MAX_COLLAB_DOC_STATE_BYTES
  )
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError('Collaborative document state byte limit must be a non-negative integer')
  }
  const byteCount = sql<number>`octet_length(${table.docState})`
  const [row] = await executor
    .select({
      byteCount,
      docState: sql<Buffer | null>`CASE WHEN ${byteCount} <= ${maxBytes} THEN ${table.docState} END`,
      sourceHash: table.sourceHash,
      stateHash: sql<
        string | null
      >`CASE WHEN ${byteCount} <= ${maxBytes} THEN encode(sha256(${table.docState}), 'hex') END`,
    })
    .from(table)
    .where(isDocument)
    .limit(1)

  if (!row) return null
  if (row.byteCount > maxBytes || row.docState === null || row.stateHash === null) {
    throw new RangeError(`Collaborative document state exceeds the ${maxBytes} byte limit`)
  }
  return {
    docState: new Uint8Array(row.docState),
    sourceHash: String(row.sourceHash),
    stateHash: row.stateHash,
  }
}

/**
 * Replace only the cached revision used to prepare this snapshot. The caller must already hold the
 * lock on the document's own row, such as the one in workspaceFiles, and validate its content
 * version in this transaction.
 */
export async function saveCollabDocStateInTx(
  tx: DbTransaction,
  document: string | CollabDocHistory,
  prepared: PreparedCollabDocState
): Promise<void> {
  assertCollabDocStateSize(prepared.docState)
  const { documentId, table, key, keyColumns, row } = toHistory(document)
  const expected = prepared.expectedState
  const matchesExpected = expected
    ? and(
        row,
        eq(table.sourceHash, expected.sourceHash),
        eq(
          sql<
            string | null
          >`CASE WHEN octet_length(${table.docState}) <= ${MAX_COLLAB_DOC_STATE_BYTES} THEN encode(sha256(${table.docState}), 'hex') END`,
          expected.stateHash
        )
      )
    : undefined

  if (
    expected?.sourceHash === prepared.sourceHash &&
    expected.stateHash === createHash('sha256').update(prepared.docState).digest('hex')
  ) {
    const [current] = await tx
      .select({ sourceHash: table.sourceHash })
      .from(table)
      .where(matchesExpected)
      .limit(1)
    if (!current) throw new CollabDocStateConflictError(documentId)
    return
  }

  const values = {
    docState: Buffer.from(prepared.docState),
    sourceHash: prepared.sourceHash,
    updatedAt: new Date(),
  }
  const [accepted] = expected
    ? await tx
        .update(table)
        .set(values)
        .where(matchesExpected)
        .returning({ sourceHash: table.sourceHash })
    : await tx
        .insert(table)
        .values({ ...key, ...values })
        .onConflictDoNothing({ target: keyColumns })
        .returning({ sourceHash: table.sourceHash })

  if (!accepted) throw new CollabDocStateConflictError(documentId)
}

/** Read a bounded canonical identity, once the caller has authorized the document. */
export async function readCollabDocId(
  executor: DbOrTx,
  document: string | CollabDocHistory
): Promise<string | null> {
  const cached = await loadCollabDocState(document, undefined, executor)
  return cached ? documentIdentity(cached.docState) : null
}

function documentIdentity(state: Uint8Array): string {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, state)
    const id = doc.getMap(FILE_DOC_SEED.configMap).get(FILE_DOC_SEED.docIdKey)
    if (typeof id !== 'string' || !id || id.length > 128)
      throw new Error('Document has no valid cached identity')
    return id
  } finally {
    doc.destroy()
  }
}

/**
 * Replace a document's history with an empty one of a new identity, so nobody holding the old one
 * can go on writing to it and its next seed starts from the saved text. Null when it has none. The
 * caller holds the document's row lock, and tells the relay which identity was retired.
 */
export async function rotateCollabDocInTx(
  tx: DbTransaction,
  document: string | CollabDocHistory
): Promise<{ retiredDocId: string; replacementDocId: string } | null> {
  const cached = await loadCollabDocState(document, undefined, tx)
  if (!cached) return null
  const retiredDocId = documentIdentity(cached.docState)
  const replacementDocId = generateId()
  const replacement = new Y.Doc()
  try {
    replacement.getMap(FILE_DOC_SEED.configMap).set(FILE_DOC_SEED.docIdKey, replacementDocId)
    await saveCollabDocStateInTx(tx, document, {
      docState: Y.encodeStateAsUpdate(replacement),
      sourceHash: '',
      expectedState: cached,
    })
  } finally {
    replacement.destroy()
  }
  return { retiredDocId, replacementDocId }
}

export type CommitCollabDocStateResult =
  | { status: 'committed'; version: number }
  | { status: 'missing' }
  | { status: 'conflict' }

/** Commit a cache-only refresh against the locked file version and the exact cached revision. */
export async function commitCollabDocState(
  workspaceId: string,
  fileId: string,
  expectedVersion: number,
  prepared: PreparedCollabDocState
): Promise<CommitCollabDocStateResult> {
  assertCollabDocStateSize(prepared.docState)
  try {
    return await db.transaction(async (tx): Promise<CommitCollabDocStateResult> => {
      const [file] = await tx
        .select({ contentUpdatedAt: workspaceFiles.contentUpdatedAt })
        .from(workspaceFiles)
        .where(
          and(
            eq(workspaceFiles.id, fileId),
            eq(workspaceFiles.workspaceId, workspaceId),
            eq(workspaceFiles.context, 'workspace'),
            isNull(workspaceFiles.deletedAt)
          )
        )
        .for('update')
        .limit(1)

      if (!file) return { status: 'missing' }
      const version = file.contentUpdatedAt.getTime()
      if (version !== expectedVersion) return { status: 'conflict' }

      await saveCollabDocStateInTx(tx, fileId, prepared)
      return { status: 'committed', version }
    })
  } catch (error) {
    if (error instanceof CollabDocStateConflictError) return { status: 'conflict' }
    throw error
  }
}
