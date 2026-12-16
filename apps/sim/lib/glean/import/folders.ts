import { folder, type SourceImportObjectType, sourceImport } from '@sim/db/schema'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { type GleanImportSection, gleanImportSectionOf } from '@/lib/glean/import/ledger'
import { type GleanRunLease, withRun } from '@/lib/glean/import/runs'
import type { GleanItemRef } from '@/lib/glean/types'
import { createFileFolderRow } from '@/lib/uploads/contexts/workspace/file-folder-manager'

/** The folders the import keeps for a person, each made when there is something to put in it. */
const GLEAN_FOLDERS = {
  root: { name: 'From Glean', parent: null },
  shared: { name: 'Shared with you', parent: 'root' },
  chats: { name: 'Chats', parent: 'root' },
  projects: { name: 'Projects', parent: 'root' },
} as const satisfies Record<string, { name: string; parent: string | null }>

type GleanFolder = keyof typeof GLEAN_FOLDERS

interface GleanLanding {
  /** What the person finds there. */
  type: SourceImportObjectType
  /** Whether that is in their own workspace, which they may not have yet. */
  inWorkspace: boolean
  folder?: GleanFolder
}

/** Where each section's items land. The import, the writers and the report all go by it. */
export const GLEAN_LANDINGS: Record<GleanImportSection, GleanLanding> = {
  meeting: { type: 'meeting', inWorkspace: false },
  artifact: { type: 'workspace_folder', inWorkspace: true, folder: 'root' },
  shared_artifact: { type: 'workspace_folder', inWorkspace: true, folder: 'shared' },
  memory: { type: 'memory', inWorkspace: false },
  project_file: { type: 'workspace_folder', inWorkspace: true, folder: 'root' },
  go_link: { type: 'sim_link', inWorkspace: false },
  project: { type: 'workspace_folder', inWorkspace: true, folder: 'projects' },
  agent: { type: 'workspace_folder', inWorkspace: true, folder: 'root' },
  shared_agent: { type: 'workspace_folder', inWorkspace: true, folder: 'shared' },
  skill: { type: 'skill', inWorkspace: true },
  chat: { type: 'workspace_folder', inWorkspace: true, folder: 'chats' },
}

/** The folder an item goes in, once the import has made it. */
export function folderFor(
  item: Pick<GleanItemRef, 'kind' | 'ownedByCaller'>,
  destinations: Readonly<Record<string, string>>
): string {
  const { folder } = GLEAN_LANDINGS[gleanImportSectionOf(item.kind, item.ownedByCaller)]
  const id = folder && destinations[folder]
  if (!id) throw new Error('The folder for an imported item was not made')
  return id
}

/**
 * Makes sure the person has these folders and returns all the import knows of. A folder they
 * renamed or moved is still theirs to the import; one they deleted is made again for what is new.
 */
export async function ensureFolders(
  held: GleanRunLease,
  workspaceId: string,
  sections: Iterable<GleanImportSection>
): Promise<Record<string, string>> {
  return withRun(held, 'share', async (tx) => {
    const [row] = await tx
      .select({ destinations: sourceImport.destinations })
      .from(sourceImport)
      .where(eq(sourceImport.id, held.importId))
      .for('update')
    const known = row.destinations
    const ids = Object.values(known)
    const live = new Set(
      ids.length === 0
        ? []
        : (
            await tx
              .select({ id: folder.id })
              .from(folder)
              .where(
                and(
                  inArray(folder.id, ids),
                  eq(folder.workspaceId, workspaceId),
                  eq(folder.resourceType, 'file'),
                  isNull(folder.deletedAt)
                )
              )
          ).map(({ id }) => id)
    )
    const folders: Record<string, string> = Object.fromEntries(
      Object.entries(known).filter(([, id]) => live.has(id))
    )
    let made = false
    const ensure = async (name: GleanFolder): Promise<string> => {
      const existing = folders[name]
      if (existing) return existing
      const spec = GLEAN_FOLDERS[name]
      const parentId = spec.parent === null ? null : await ensure(spec.parent)
      const created = await createFileFolderRow(
        {
          owner: { entityType: 'workspace', entityId: workspaceId },
          userId: held.person.userId,
          name: spec.name,
          parentId,
          exactName: false,
        },
        tx
      )
      folders[name] = created.id
      made = true
      return created.id
    }
    for (const section of sections) {
      const { folder } = GLEAN_LANDINGS[section]
      if (folder) await ensure(folder)
    }
    if (made) {
      await tx
        .update(sourceImport)
        .set({ destinations: folders, updatedAt: new Date() })
        .where(eq(sourceImport.id, held.importId))
    }
    return folders
  })
}
