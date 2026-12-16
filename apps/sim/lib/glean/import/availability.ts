import { db } from '@sim/db'
import { sourceImport, sourceImportRun, sourceImportSettings } from '@sim/db/schema'
import { and, eq, exists, isNotNull, or } from 'drizzle-orm'
import { IMPORT_SOURCE } from '@/lib/glean/import/conditions'

interface GleanImportViewer {
  organizationId: string
  userId: string
  isAdmin: boolean
}

/**
 * Whether importing from Glean has anything for this person: it is on, or it was and left something
 * to read. That is their own report, or, for an admin, how far the organization's members got.
 */
export async function hasGleanImport({
  organizationId,
  userId,
  isAdmin,
}: GleanImportViewer): Promise<boolean> {
  const [[on], [begun]] = await Promise.all([
    db
      .select({ source: sourceImportSettings.source })
      .from(sourceImportSettings)
      .where(
        and(
          eq(sourceImportSettings.organizationId, organizationId),
          eq(sourceImportSettings.source, IMPORT_SOURCE),
          eq(sourceImportSettings.enabled, true)
        )
      )
      .limit(1),
    db
      .select({ id: sourceImport.id })
      .from(sourceImport)
      .where(
        and(
          eq(sourceImport.organizationId, organizationId),
          eq(sourceImport.source, IMPORT_SOURCE),
          eq(sourceImport.scope, 'person'),
          isAdmin ? undefined : eq(sourceImport.userId, userId),
          or(
            isNotNull(sourceImport.connectedAt),
            isNotNull(sourceImport.firstImportedAt),
            /** Turned off during someone's first look through their Glean, which waits to go on. */
            exists(
              db
                .select({ id: sourceImportRun.id })
                .from(sourceImportRun)
                .where(eq(sourceImportRun.importId, sourceImport.id))
            )
          )
        )
      )
      .limit(1),
  ])
  return on !== undefined || begun !== undefined
}
