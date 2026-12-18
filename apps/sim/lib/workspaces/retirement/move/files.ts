import {
  pinnedItem,
  publicShare,
  type WorkspaceFileRow,
  workspaceFiles,
  workspaceFileVersion,
} from '@sim/db/schema'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { RetiredItemBlocker } from '@/lib/api/contracts/v2/retired-workspaces'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { handoffFileCreatorsInTx } from '@/lib/uploads/contexts/workspace/creator-handoff'
import { workspaceFileNameFolderCondition } from '@/lib/uploads/contexts/workspace/file-folder-manager'
import { suffixedName } from '@/lib/uploads/contexts/workspace/file-manager'
import { getWorkspaceFileSize } from '@/lib/uploads/shared/types'
import { fileOwnerCondition } from '@/lib/workspace-files/ownership-query'
import {
  copyGeneratedDocuments,
  type FileReferences,
  isTooLargeToRead,
  readFileReferences,
} from '@/lib/workspaces/retirement/move/file-content'
import { freeName, type MoveScope } from '@/lib/workspaces/retirement/move/scope'

const READ_CONCURRENCY = 4

/** The live files of a workspace's Files page among `ids`. */
function liveFiles(executor: DbOrTx, workspaceId: string, ids: readonly string[]) {
  return executor
    .select()
    .from(workspaceFiles)
    .where(
      and(
        inArray(workspaceFiles.id, [...ids]),
        fileOwnerCondition({ entityType: 'workspace', entityId: workspaceId }),
        isNull(workspaceFiles.deletedAt)
      )
    )
    .orderBy(asc(workspaceFiles.id))
}

/** What a file displays, read from the bytes stored under `key`. */
interface PreparedFile extends FileReferences {
  key: string
  /** A generated document whose versions, with the others requested, are more than one move copies. */
  tooManyVersions: boolean
}

/**
 * Reads what the files display and copies the documents built from them, ahead of the transaction,
 * which must not wait on object storage.
 */
export async function prepareFiles(
  executor: DbOrTx,
  sourceWorkspaceId: string,
  targetWorkspaceId: string,
  ids: readonly string[]
): Promise<Map<string, PreparedFile>> {
  if (ids.length === 0) return new Map()
  const files = await liveFiles(executor, sourceWorkspaceId, ids)
  const tooManyVersions = await copyGeneratedDocuments(
    executor,
    files,
    sourceWorkspaceId,
    targetWorkspaceId
  )
  const prepared = await mapWithConcurrency(files, READ_CONCURRENCY, async (file) => {
    const references = await readFileReferences(file, sourceWorkspaceId)
    return [
      file.id,
      { key: file.key, ...references, tooManyVersions: tooManyVersions.has(file.id) },
    ] as const
  })
  return new Map(prepared)
}

/** Locks the requested files that are in the source workspace. */
export async function lockFiles(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  ids: readonly string[]
): Promise<WorkspaceFileRow[]> {
  return ids.length === 0 ? [] : liveFiles(tx, sourceWorkspaceId, ids).for('update')
}

/** The files that cannot move, and the files they display that would stay behind. */
export async function findFileBlockers(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  files: readonly WorkspaceFileRow[],
  prepared: ReadonlyMap<string, PreparedFile>
): Promise<RetiredItemBlocker[]> {
  const contents = files.map((file) => {
    const content = prepared.get(file.id)
    if (content?.key !== file.key) {
      throw new OrchestrationError(
        'conflict',
        'A file changed while it was being moved. Try again.'
      )
    }
    return { file, content }
  })
  const left = await findFilesLeftBehind(
    tx,
    sourceWorkspaceId,
    contents.map(({ content }) => content),
    new Set(files.map((file) => file.id))
  )
  return contents.flatMap(({ file, content }): RetiredItemBlocker[] => {
    const item = { kind: 'file', id: file.id, name: file.originalName } as const
    if (isTooLargeToRead(file))
      return [{ ...item, reason: 'too_large', missing: [], clearable: false }]
    if (!content.complete)
      return [{ ...item, reason: 'unchecked_content', missing: [], clearable: false }]
    const missing = left.filter(
      ({ id, key }) => content.ids.includes(id) || content.keys.includes(key)
    )
    if (missing.length === 0) {
      return content.tooManyVersions
        ? [{ ...item, reason: 'too_many_documents', missing: [], clearable: false }]
        : []
    }
    return [
      {
        ...item,
        reason: 'missing_dependency',
        missing: missing.map(({ id, name }) => ({ kind: 'file', id, name })),
        clearable: false,
      },
    ]
  })
}

/**
 * The displayed files that are still in the source workspace and not among `moving`. One that is
 * deleted or lives elsewhere does not display today either, so nothing is lost by the move.
 */
async function findFilesLeftBehind(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  references: readonly FileReferences[],
  moving: ReadonlySet<string>
) {
  const ids = [...new Set(references.flatMap((reference) => reference.ids))]
  const keys = [...new Set(references.flatMap((reference) => reference.keys))]
  if (ids.length === 0 && keys.length === 0) return []
  const rows = await tx
    .select({
      id: workspaceFiles.id,
      key: workspaceFiles.key,
      name: workspaceFiles.originalName,
    })
    .from(workspaceFiles)
    .where(
      and(
        fileOwnerCondition({ entityType: 'workspace', entityId: sourceWorkspaceId }),
        isNull(workspaceFiles.deletedAt),
        or(inArray(workspaceFiles.id, ids), inArray(workspaceFiles.key, keys))
      )
    )
    .orderBy(asc(workspaceFiles.originalName), asc(workspaceFiles.id))
  return rows.filter((row) => !moving.has(row.id))
}

/**
 * Gives the files to the target workspace, at its root because folders cannot change workspace.
 * Ids, storage keys and version history stay. Public links are removed: they were made for the old
 * workspace, and the database refuses to carry one to another. The caller holds the directory and
 * workspace locks of both workspaces and the files' row locks. Returns the bytes that move with them.
 */
export async function rehomeFiles(
  tx: DbTransaction,
  { targetWorkspaceId, ownerId }: MoveScope,
  files: readonly WorkspaceFileRow[]
): Promise<number> {
  if (files.length === 0) return 0
  const ids = files.map((file) => file.id)
  await tx
    .delete(publicShare)
    .where(and(eq(publicShare.resourceType, 'file'), inArray(publicShare.resourceId, ids)))
  await tx
    .delete(pinnedItem)
    .where(and(eq(pinnedItem.resourceType, 'file'), inArray(pinnedItem.resourceId, ids)))
  /** Also writes the first version of a file that has none, so it keeps its original author. */
  await handoffFileCreatorsInTx(tx, inArray(workspaceFiles.id, ids), ownerId)

  /**
   * A file and its versions must name one workspace, which the database checks per statement. The
   * check waits until both are written, then runs here, so nothing later in the transaction is
   * exempt from it.
   */
  await tx.execute(sql`SET CONSTRAINTS workspace_files_validate_relations DEFERRED`)
  for (const file of files) {
    const name = await freeName(
      (copy) => suffixedName(file.originalName, copy),
      async (candidate) => {
        const [taken] = await tx
          .select({ id: workspaceFiles.id })
          .from(workspaceFiles)
          .where(
            and(
              fileOwnerCondition({ entityType: 'workspace', entityId: targetWorkspaceId }),
              eq(workspaceFiles.originalName, candidate),
              workspaceFileNameFolderCondition(null),
              isNull(workspaceFiles.deletedAt)
            )
          )
          .limit(1)
        return taken !== undefined
      }
    )
    await tx
      .update(workspaceFiles)
      .set({
        workspaceId: targetWorkspaceId,
        folderId: null,
        originalName: name,
        updatedAt: new Date(),
      })
      .where(eq(workspaceFiles.id, file.id))
  }
  await tx
    .update(workspaceFileVersion)
    .set({ workspaceId: targetWorkspaceId })
    .where(inArray(workspaceFileVersion.fileId, ids))
  await tx.execute(sql`SET CONSTRAINTS workspace_files_validate_relations IMMEDIATE`)

  return files.reduce((total, file) => total + getWorkspaceFileSize(file), 0)
}
