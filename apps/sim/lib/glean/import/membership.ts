import { gleanImport, gleanImportRun } from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { runUnfinished } from '@/lib/glean/import/conditions'

/**
 * What leaving an organization does to a person's import from Glean: it stops for good. Its record
 * stays, so that someone who comes back is not given a second copy of everything. Runs in the
 * transaction that ends the membership.
 */
export async function stopMemberGleanImport(
  tx: DbTransaction,
  { organizationId, userId }: { organizationId: string; userId: string }
): Promise<void> {
  const own = and(eq(gleanImport.organizationId, organizationId), eq(gleanImport.userId, userId))
  const now = new Date()
  await tx
    .update(gleanImportRun)
    .set({ status: 'canceled', completedAt: now })
    .where(
      and(
        inArray(
          gleanImportRun.importId,
          tx.select({ id: gleanImport.id }).from(gleanImport).where(own)
        ),
        runUnfinished
      )
    )
  await tx
    .update(gleanImport)
    .set({ keepImporting: false, nextRunAt: null, updatedAt: now })
    .where(own)
}
