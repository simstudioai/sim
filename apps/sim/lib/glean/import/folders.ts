import { db } from '@sim/db'
import { folder, gleanImport, workspace } from '@sim/db/schema'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { type GleanRunLease, withRun } from '@/lib/glean/import/runs'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { createFileFolderRow } from '@/lib/uploads/contexts/workspace/file-folder-manager'

/** The folders the import keeps for a person, each made when there is something to put in it. */
const GLEAN_FOLDERS = {
  root: { name: 'From Glean', parent: null },
  shared: { name: 'Shared with you', parent: 'root' },
} as const satisfies Record<string, { name: string; parent: string | null }>

export type GleanFolder = keyof typeof GLEAN_FOLDERS

/** The person's own workspace in the organization; null while they have none. */
export async function findPersonalWorkspace(
  { organizationId, userId }: GleanImportPerson,
  executor: DbOrTx = db
): Promise<string | null> {
  const [row] = await executor
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNull(workspace.archivedAt)
      )
    )
  return row?.id ?? null
}

/**
 * Makes sure the person has these folders and returns all the import knows of. A folder they
 * renamed or moved is still theirs to the import; one they deleted is made again for what is new.
 */
export async function ensureFolders(
  held: GleanRunLease,
  workspaceId: string,
  wanted: ReadonlySet<GleanFolder>
): Promise<Record<string, string>> {
  return withRun(held, 'share', async (tx) => {
    const [row] = await tx
      .select({ destinations: gleanImport.destinations })
      .from(gleanImport)
      .where(eq(gleanImport.id, held.importId))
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
    for (const name of wanted) await ensure(name)
    if (made) {
      await tx
        .update(gleanImport)
        .set({ destinations: folders, updatedAt: new Date() })
        .where(eq(gleanImport.id, held.importId))
    }
    return folders
  })
}
