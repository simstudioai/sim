import { db } from '@sim/db'
import { sourceImportSettings } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { IMPORT_SOURCE } from '@/lib/glean/import/conditions'

/**
 * Whether an admin of the organization has ever set importing from Glean up. Turning it off does
 * not undo that: every member still finds the page, which says that it is off or holds their report.
 */
export async function isGleanImportSetUp(organizationId: string): Promise<boolean> {
  const [settings] = await db
    .select({ source: sourceImportSettings.source })
    .from(sourceImportSettings)
    .where(
      and(
        eq(sourceImportSettings.organizationId, organizationId),
        eq(sourceImportSettings.source, IMPORT_SOURCE)
      )
    )
    .limit(1)
  return settings !== undefined
}
