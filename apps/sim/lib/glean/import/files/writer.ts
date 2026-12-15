import {
  type GleanImportExtraObject,
  type GleanImportObjectRef,
  workspaceFileCollabState,
  workspaceFiles,
} from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { prepareFileAccountingInTx } from '@/lib/billing/storage/accounting'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { copyName, type RenderedFile, renderArtifact } from '@/lib/glean/import/files/render'
import { findPersonalWorkspace } from '@/lib/glean/import/folders'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanItemWriter, GleanWriteInput, GleanWriteResult } from '@/lib/glean/import/writer'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import {
  commitFileContentInTx,
  commitFileCreateInTx,
  discardStagedFileContent,
  type StagedFileContent,
  stageFileContent,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { enqueueWorkspaceFileStorageCleanups } from '@/lib/uploads/contexts/workspace/file-storage-cleanup-outbox'
import { enqueueFileLiveDocReconciliation } from '@/lib/uploads/server/live-doc-outbox'
import { isMarkdownFile } from '@/lib/uploads/utils/file'
import { lockFileDirectories } from '@/lib/workspace-files/locks'

/** One file's bytes, in storage and waiting for a file to hold them. */
interface StagedGleanFile {
  content: StagedFileContent
  hash: string
}

interface StagedArtifact {
  workspaceId: string
  file: StagedGleanFile
  comments: StagedGleanFile | null
  notes: GleanImportNote[]
}

const COMMENTS_KEY = 'comments'

type FileRow = typeof workspaceFiles.$inferSelect

/** What became of one file, with the copy beside it, if it has one. */
type FileOutcome =
  | { outcome: 'created' | 'updated'; object: GleanImportObjectRef }
  | { outcome: 'conflict_copy'; copy: GleanImportObjectRef }
  | { outcome: 'unchanged' | 'kept_sim_edit' | 'deleted_in_sim' }

function refTo(row: FileRow, hash: string): GleanImportObjectRef {
  return {
    type: 'workspace_file',
    id: row.id,
    revision: row.contentUpdatedAt.toISOString(),
    contentHash: hash,
  }
}

/** Writes an item's files in one transaction, counting their size and what bytes were used. */
class FileTransaction {
  private used = new Set<string>()
  private bytes = 0

  constructor(
    private readonly tx: DbTransaction,
    private readonly workspaceId: string,
    private readonly userId: string
  ) {}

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
    { content, hash }: StagedGleanFile,
    folderId: string | null,
    name?: string
  ): Promise<GleanImportObjectRef> {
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
    return refTo(row, hash)
  }

  private async replace(
    row: FileRow,
    { content, hash }: StagedGleanFile
  ): Promise<GleanImportObjectRef> {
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
    return refTo(file, hash)
  }

  /**
   * Brings one file up to Glean's version, or puts that version beside it where the person has, or
   * may have, made the file their own.
   */
  async write(
    staged: StagedGleanFile,
    prior: { object: GleanImportObjectRef; conflictCopy: GleanImportObjectRef | null } | null,
    folderId: string | null
  ): Promise<FileOutcome> {
    const { hash } = staged
    if (!prior) return { outcome: 'created', object: await this.create(staged, folderId) }

    const row = await this.lock(prior.object.id)
    if (!row) return { outcome: 'deleted_in_sim' }
    if (prior.object.contentHash === hash) return { outcome: 'unchanged' }
    /** Moved out of the person's workspace, where it is no longer the import's to change. */
    if (row.workspaceId !== this.workspaceId) return { outcome: 'kept_sim_edit' }
    const edited = row.contentUpdatedAt.toISOString() !== prior.object.revision
    if (!edited && !(await this.wasOpened(row))) {
      return { outcome: 'updated', object: await this.replace(row, staged) }
    }

    const copyTo = async (folderId: string | null): Promise<FileOutcome> => ({
      outcome: 'conflict_copy',
      copy: await this.create(staged, folderId, copyName(row.originalName)),
    })
    if (!prior.conflictCopy) return copyTo(row.folderId)
    if (prior.conflictCopy.contentHash === hash) return { outcome: 'kept_sim_edit' }
    const copyRow = await this.lock(prior.conflictCopy.id)
    if (
      !copyRow ||
      copyRow.workspaceId !== this.workspaceId ||
      copyRow.contentUpdatedAt.toISOString() !== prior.conflictCopy.revision
    ) {
      return { outcome: 'kept_sim_edit' }
    }
    if (await this.wasOpened(copyRow)) return copyTo(copyRow.folderId)
    return { outcome: 'conflict_copy', copy: await this.replace(copyRow, staged) }
  }

  /** Counts what was written and lets go of the staged bytes nothing took. */
  async finish(
    applyDelta: (bytes: number) => Promise<unknown>,
    staged: readonly StagedFileContent[]
  ): Promise<void> {
    const unused = staged.filter(({ key }) => !this.used.has(key)).map(({ key }) => key)
    if (unused.length > 0) {
      await enqueueWorkspaceFileStorageCleanups(this.tx, unused, 'workspace')
    }
    await applyDelta(this.bytes)
  }
}

function contentsOf({ file, comments }: StagedArtifact): StagedFileContent[] {
  return [file, comments].flatMap((staged) => (staged ? [staged.content] : []))
}

/** The comments file beside the document, recorded as the item's other object. */
function asExtra(
  outcome: FileOutcome,
  before: GleanImportExtraObject | undefined
): GleanImportExtraObject {
  const conflictCopy = before?.conflictCopy ?? null
  switch (outcome.outcome) {
    case 'created':
    case 'updated':
      return { key: COMMENTS_KEY, object: outcome.object, conflictCopy }
    case 'conflict_copy':
      return { key: COMMENTS_KEY, object: before?.object ?? null, conflictCopy: outcome.copy }
    case 'deleted_in_sim':
      return { key: COMMENTS_KEY, object: null, conflictCopy }
    default:
      return { key: COMMENTS_KEY, object: before?.object ?? null, conflictCopy }
  }
}

async function writeArtifact(
  tx: DbTransaction,
  { person, item, prior, destinations, staged }: GleanWriteInput<'artifact', StagedArtifact | null>
): Promise<GleanWriteResult> {
  if (!staged) return { outcome: 'waiting', reason: 'no_personal_workspace' }
  const { workspaceId } = staged
  const folderId = item.ownedByCaller ? destinations.root : destinations.shared
  if (!folderId) throw new Error('The folder for imported documents was not made')

  const accounting = await prepareFileAccountingInTx(tx, {
    entityType: 'workspace',
    entityId: workspaceId,
  })
  await lockFileDirectories(tx, [{ entityType: 'workspace', entityId: workspaceId }])
  const files = new FileTransaction(tx, workspaceId, person.userId)
  const main = await files.write(staged.file, prior, folderId)

  const before = prior?.extraObjects.find(({ key }) => key === COMMENTS_KEY)
  const commentsDeleted = before !== undefined && before.object === null
  let extraObjects: GleanImportExtraObject[] | undefined
  if (staged.comments && main.outcome !== 'deleted_in_sim' && !commentsDeleted) {
    const known = before?.object
      ? { object: before.object, conflictCopy: before.conflictCopy }
      : null
    extraObjects = [asExtra(await files.write(staged.comments, known, folderId), before)]
  }
  await files.finish((bytes) => accounting.mutation.applyDelta(bytes), contentsOf(staged))

  const { notes } = staged
  switch (main.outcome) {
    case 'created':
    case 'updated':
    case 'conflict_copy':
      return { ...main, extraObjects, notes }
    case 'deleted_in_sim':
      return { outcome: 'deleted_in_sim' }
    default:
      return { outcome: main.outcome, extraObjects }
  }
}

/**
 * Brings Glean documents into the person's own workspace as files. A file the person edited is
 * never written to again: Glean's newer version goes into a copy beside it.
 */
export const gleanFileWriter: GleanItemWriter<'artifact', StagedArtifact | null> = {
  kind: 'artifact',
  async stage({ person, item }) {
    const workspaceId = await findPersonalWorkspace(person)
    if (!workspaceId) return null
    if (
      await isWorkspaceCapabilityWithheld(
        person.userId,
        workspaceId,
        'files.use',
        person.organizationId
      )
    ) {
      throw new OrchestrationError('forbidden', 'Your organization has turned off files for you')
    }
    const { file, comments, notes } = renderArtifact(item)
    const stageFile = async (rendered: RenderedFile): Promise<StagedGleanFile> => ({
      hash: rendered.hash,
      content: await stageFileContent({
        owner: { entityType: 'workspace', entityId: workspaceId },
        userId: person.userId,
        name: rendered.name,
        contentType: rendered.contentType,
        content: rendered.bytes,
      }),
    })
    const main = await stageFile(file)
    try {
      return { workspaceId, file: main, comments: comments && (await stageFile(comments)), notes }
    } catch (error) {
      await discardStagedFileContent(main.content)
      throw error
    }
  },
  write: writeArtifact,
  async discard(staged) {
    if (staged) await Promise.all(contentsOf(staged).map(discardStagedFileContent))
  },
}
