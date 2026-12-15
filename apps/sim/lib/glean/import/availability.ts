import { db } from '@sim/db'
import { gleanImportSettings } from '@sim/db/schema'
import { and, eq, gt } from 'drizzle-orm'
import { reportCutoff } from '@/lib/glean/import/schedule'

/** Whether the organization has an import to show its members: set up, and not yet deleted. */
export async function hasGleanImport(organizationId: string): Promise<boolean> {
  const rows = await db.$count(
    gleanImportSettings,
    and(
      eq(gleanImportSettings.organizationId, organizationId),
      gt(gleanImportSettings.shutoffAt, reportCutoff(new Date()))
    )
  )
  return rows > 0
}
