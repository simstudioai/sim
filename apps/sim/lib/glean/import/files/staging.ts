import { db } from '@sim/db'
import { workspaceFiles, workspaceFileVersion } from '@sim/db/schema'
import { eq, exists, or, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import {
  GLEAN_IMPORT_STAGED_FILE_EVENT,
  type GleanImportStagedFile,
} from '@/lib/glean/import/events'
import type { RenderedFile } from '@/lib/glean/import/files/render'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import {
  discardStagedFileContent,
  type StagedFileContent,
  stageFileContent,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { enqueueWorkspaceFileStorageCleanups } from '@/lib/uploads/contexts/workspace/file-storage-cleanup-outbox'
import { ensureFileNameExtension } from '@/lib/uploads/utils/file'
import { findMemberWorkspace } from '@/lib/workspaces/member-workspaces/find'

/** Long after any worker that stored bytes could still give them a file. */
const UNUSED_AFTER_MS = 6 * 3_600_000
/** A worker held up for longer than this stores them again, so it never commits deleted bytes. */
const USABLE_FOR_MS = 3_600_000

/** Files of one item, stored and waiting for a transaction to make them the person's. */
export interface StagedFiles<Name extends string> {
  workspaceId: string
  files: Partial<Record<Name, StagedFileContent>>
  stagedAt: number
}

/**
 * Stores an item's files before the transaction that writes them; null while the person has no
 * workspace to put them in. Each object is recorded before it is stored, so that one left behind
 * by a worker that died is found and deleted, and none is named after what the person called it.
 */
export async function stageFiles<Name extends string>(
  person: GleanImportPerson,
  rendered: Partial<Record<Name, RenderedFile | null>>
): Promise<StagedFiles<Name> | null> {
  const workspaceId = await findMemberWorkspace(person)
  if (!workspaceId) return null
  const { userId, organizationId } = person
  if (await isWorkspaceCapabilityWithheld(userId, workspaceId, 'files.use', organizationId)) {
    throw new OrchestrationError('forbidden', 'Your organization has turned off files for you')
  }
  const staged: StagedFiles<Name> = { workspaceId, files: {}, stagedAt: Date.now() }
  try {
    for (const [name, file] of Object.entries(rendered) as [Name, RenderedFile | null][]) {
      if (!file) continue
      staged.files[name] = await stageFileContent({
        owner: { entityType: 'workspace', entityId: workspaceId },
        userId,
        name: file.name,
        contentType: file.contentType,
        content: file.bytes,
        storageName: ensureFileNameExtension('imported', file.contentType),
        beforeUpload: async (key) => {
          await enqueueOutboxEvent<GleanImportStagedFile>(
            db,
            GLEAN_IMPORT_STAGED_FILE_EVENT,
            { key },
            { availableAt: new Date(Date.now() + UNUSED_AFTER_MS) }
          )
        },
      })
    }
    return staged
  } catch (error) {
    await discardFiles(staged)
    throw error
  }
}

/** The files to commit, refused once they are too old to be sure they are still there. */
export function contentsToCommit(staged: StagedFiles<string>): StagedFileContent[] {
  if (Date.now() - staged.stagedAt > USABLE_FOR_MS) {
    throw new Error('Imported files were stored too long ago to commit')
  }
  return contentsOf(staged)
}

function contentsOf({ files }: StagedFiles<string>): StagedFileContent[] {
  return Object.values(files).filter((file) => file !== undefined)
}

/** Lets go of files whose transaction did not commit. */
export async function discardFiles(staged: StagedFiles<string>): Promise<void> {
  await Promise.all(contentsOf(staged).map(discardStagedFileContent))
}

/**
 * Deletes a stored object that no file, nor any version of one, ever came to hold. Both are asked
 * in one statement: between two, an edit could move the bytes from the file to its history.
 */
export async function deleteUnusedBytes(key: string): Promise<void> {
  const file = db
    .select({ id: workspaceFiles.id })
    .from(workspaceFiles)
    .where(eq(workspaceFiles.key, key))
  const version = db
    .select({ id: workspaceFileVersion.id })
    .from(workspaceFileVersion)
    .where(eq(workspaceFileVersion.key, key))
  const [row] = await db.execute<{ held: boolean }>(
    sql`SELECT ${or(exists(file), exists(version))} AS held`
  )
  if (!row.held) await enqueueWorkspaceFileStorageCleanups(db, [key], 'workspace')
}
