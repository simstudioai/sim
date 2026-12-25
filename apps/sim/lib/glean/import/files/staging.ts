import { GleanFilesOffError } from '@/lib/glean/import/errors'
import type { RenderedFile } from '@/lib/glean/import/files/render'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import {
  discardStagedFileContent,
  type StagedFileContent,
  stageFileContent,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { ensureFileNameExtension } from '@/lib/uploads/utils/file'
import { findMemberWorkspace } from '@/lib/workspaces/member-workspaces/find'

/** Files of one item, stored and waiting for a transaction to make them the person's. */
export interface StagedFiles<Name extends string> {
  workspaceId: string
  files: Partial<Record<Name, StagedFileContent>>
}

/**
 * Stores an item's files before the transaction that writes them; null while the person has no
 * workspace to put them in. No stored object is named after what the person called it.
 */
export async function stageFiles<Name extends string>(
  person: GleanImportPerson,
  rendered: Partial<Record<Name, RenderedFile | null>>
): Promise<StagedFiles<Name> | null> {
  const workspaceId = await findMemberWorkspace(person)
  if (!workspaceId) return null
  const { userId, organizationId } = person
  /** The person's own import, continuing their request. */
  if (
    await isWorkspaceCapabilityWithheld(authenticatedPerson(userId), workspaceId, 'files.use', {
      organizationId,
    })
  ) {
    throw new GleanFilesOffError()
  }
  const staged: StagedFiles<Name> = { workspaceId, files: {} }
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
        deleteIfAbandoned: true,
      })
    }
    return staged
  } catch (error) {
    await discardFiles(staged)
    throw error
  }
}

/** Lets go of files whose transaction did not commit. */
export async function discardFiles({ files }: StagedFiles<string>): Promise<void> {
  const contents = Object.values(files).filter((file) => file !== undefined)
  await Promise.all(contents.map(discardStagedFileContent))
}
