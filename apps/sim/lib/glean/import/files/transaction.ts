import path from 'node:path'
import {
  type SourceImportObjectRef,
  workspaceFileCollabState,
  workspaceFiles,
} from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { prepareFileAccountingInTx } from '@/lib/billing/storage/accounting'
import type { DbTransaction } from '@/lib/db/types'
import { copyName } from '@/lib/glean/import/files/render'
import { fileRevision } from '@/lib/glean/import/files/revision'
import { createFileFolderRow } from '@/lib/uploads/contexts/workspace/file-folder-manager'
import {
  commitFileContentInTx,
  commitFileCreateInTx,
  FileConflictError,
  renameFileInTx,
  type StagedFileContent,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { enqueueWorkspaceFileStorageCleanups } from '@/lib/uploads/contexts/workspace/file-storage-cleanup-outbox'
import { enqueueFileLiveDocReconciliation } from '@/lib/uploads/server/live-doc-outbox'
import { isMarkdownFile } from '@/lib/uploads/utils/file'
import { lockFileDirectories } from '@/lib/workspace-files/locks'

type FileRow = typeof workspaceFiles.$inferSelect

/**
 * The file's name with the ending this content needs: Glean may have a file today of what it had
 * only as text before. One whose kind has not changed keeps whatever the person called it.
 */
function nameFor(row: FileRow, content: StagedFileContent): string {
  if (row.contentType === content.contentType) return row.originalName
  const stem = path.basename(row.originalName, path.extname(row.originalName))
  return `${stem}${path.extname(content.name)}`
}

/** What became of one file, with the copy beside it, if it has one. */
export type FileOutcome =
  | { outcome: 'created' | 'updated'; object: SourceImportObjectRef }
  | { outcome: 'conflict_copy'; copy: SourceImportObjectRef }
  | { outcome: 'unchanged' | 'kept_sim_edit' | 'deleted_in_sim' }

/** What Glean's content is told apart by: the bytes last given to the file. */
function hashOf({ contentHash }: StagedFileContent): string {
  if (contentHash === null) throw new Error('Imported bytes are always hashed')
  return contentHash
}

function refTo(row: FileRow, content: StagedFileContent): SourceImportObjectRef {
  return {
    type: 'workspace_file',
    id: row.id,
    revision: fileRevision(row.contentUpdatedAt),
    contentHash: hashOf(content),
  }
}

/**
 * Writes an item's files in the import's transaction. This is where a person's own words are kept
 * safe, so every kind of item that becomes a file is written through here.
 */
export class FileTransaction {
  private readonly used = new Set<string>()
  private bytes = 0

  private constructor(
    private readonly tx: DbTransaction,
    private readonly workspaceId: string,
    private readonly userId: string,
    private readonly applyDelta: (bytes: number) => Promise<unknown>
  ) {}

  /** Takes the locks every writer of a workspace's files takes, in the order they take them. */
  static async open(
    tx: DbTransaction,
    workspaceId: string,
    userId: string
  ): Promise<FileTransaction> {
    const owner = { entityType: 'workspace', entityId: workspaceId } as const
    const { mutation } = await prepareFileAccountingInTx(tx, owner)
    await lockFileDirectories(tx, [owner])
    return new FileTransaction(tx, workspaceId, userId, (bytes) => mutation.applyDelta(bytes))
  }

  private get owner() {
    return { entityType: 'workspace' as const, entityId: this.workspaceId }
  }

  /** The file, locked; null once it is deleted, for good or not. */
  private async lock(fileId: string): Promise<FileRow | null> {
    const [row] = await this.tx
      .select()
      .from(workspaceFiles)
      .where(eq(workspaceFiles.id, fileId))
      .for('update')
    return row && row.deletedAt === null ? row : null
  }

  /**
   * Whether the document was ever opened in Sim's editor. It may then hold words that are not
   * saved yet, which nothing here could see and an update could take away.
   */
  private async wasOpened(row: FileRow): Promise<boolean> {
    const [state] = await this.tx
      .select({ fileId: workspaceFileCollabState.fileId })
      .from(workspaceFileCollabState)
      .where(eq(workspaceFileCollabState.fileId, row.id))
    return state !== undefined
  }

  private async create(
    content: StagedFileContent,
    folderId: string | null,
    name?: string
  ): Promise<SourceImportObjectRef> {
    const row = await commitFileCreateInTx(this.tx, {
      owner: this.owner,
      staged: content,
      userId: this.userId,
      name,
      folderId,
      secretProvenance: EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE,
    })
    this.used.add(content.key)
    this.bytes += content.size
    return refTo(row, content)
  }

  /** Gives a file the ending its new content needs, unless every name for it is taken. */
  private async renameFor(row: FileRow, content: StagedFileContent): Promise<void> {
    const name = nameFor(row, content)
    if (name === row.originalName) return
    for (const free of [name, copyName(name)]) {
      try {
        await renameFileInTx(this.tx, this.owner, row.id, free)
        return
      } catch (error) {
        if (!(error instanceof FileConflictError)) throw error
      }
    }
  }

  private async replace(row: FileRow, content: StagedFileContent): Promise<SourceImportObjectRef> {
    const { file, sizeDiff } = await commitFileContentInTx(this.tx, {
      owner: this.owner,
      fileId: row.id,
      staged: content,
      expectedUpdatedAt: row.contentUpdatedAt,
      version: { source: 'api', authorUserId: this.userId },
      secretProvenancePolicy: {
        mode: 'replace',
        provenance: EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE,
      },
    })
    this.used.add(content.key)
    this.bytes += sizeDiff
    if (isMarkdownFile({ type: file.contentType, name: file.originalName })) {
      await enqueueFileLiveDocReconciliation(this.tx, {
        workspaceId: this.workspaceId,
        fileId: file.id,
        version: file.contentUpdatedAt.getTime(),
      })
    }
    return refTo(file, content)
  }

  /** Makes a folder, under another name where this one is taken. */
  async makeFolder(name: string, parentId: string): Promise<string> {
    const { id } = await createFileFolderRow(
      { owner: this.owner, userId: this.userId, name, parentId, exactName: false },
      this.tx
    )
    return id
  }

  /**
   * Brings one file up to Glean's version, or puts that version beside it where the person has, or
   * may have, made the file their own.
   */
  async write(
    staged: StagedFileContent,
    prior: { object: SourceImportObjectRef; conflictCopy: SourceImportObjectRef | null } | null,
    folderId: string | null
  ): Promise<FileOutcome> {
    const hash = hashOf(staged)
    if (!prior) return { outcome: 'created', object: await this.create(staged, folderId) }

    const row = await this.lock(prior.object.id)
    if (!row) return { outcome: 'deleted_in_sim' }
    /** Moved out of the person's workspace, where it is no longer the import's to change. */
    if (row.workspaceId !== this.workspaceId) return { outcome: 'kept_sim_edit' }
    const edited = fileRevision(row.contentUpdatedAt) !== prior.object.revision
    /** Once there is a copy, that is what Glean's changes go to, even a change back. */
    if (prior.object.contentHash === hash && !prior.conflictCopy) return { outcome: 'unchanged' }
    if (!edited && !(await this.wasOpened(row))) {
      await this.renameFor(row, staged)
      return { outcome: 'updated', object: await this.replace(row, staged) }
    }

    const copyTo = async (folderId: string | null): Promise<FileOutcome> => ({
      outcome: 'conflict_copy',
      copy: await this.create(staged, folderId, copyName(nameFor(row, staged))),
    })
    if (!prior.conflictCopy) return copyTo(row.folderId)
    if (prior.conflictCopy.contentHash === hash) return { outcome: 'kept_sim_edit' }
    const copyRow = await this.lock(prior.conflictCopy.id)
    if (
      !copyRow ||
      copyRow.workspaceId !== this.workspaceId ||
      fileRevision(copyRow.contentUpdatedAt) !== prior.conflictCopy.revision
    ) {
      return { outcome: 'kept_sim_edit' }
    }
    if (await this.wasOpened(copyRow)) return copyTo(copyRow.folderId)
    await this.renameFor(copyRow, staged)
    return { outcome: 'conflict_copy', copy: await this.replace(copyRow, staged) }
  }

  /** Counts what was written and lets go of the stored bytes nothing took. */
  async finish(staged: readonly StagedFileContent[]): Promise<void> {
    const unused = staged.filter(({ key }) => !this.used.has(key)).map(({ key }) => key)
    if (unused.length > 0) {
      await enqueueWorkspaceFileStorageCleanups(this.tx, unused, 'workspace')
    }
    await this.applyDelta(this.bytes)
  }
}
