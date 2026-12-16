import { sourceImport, sourceImportRun } from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'

/**
 * What leaving an organization does to a person's imports there, from every source: they end, and
 * what was recorded of them goes. What came over stays, under its own rules.
 * Runs in the transaction that ends the membership, and takes the runs first, as their workers do.
 */
export async function deleteMemberImports(
  tx: DbTransaction,
  { organizationId, userId }: { organizationId: string; userId: string }
): Promise<void> {
  const theirs = and(
    eq(sourceImport.organizationId, organizationId),
    eq(sourceImport.userId, userId)
  )
  await tx
    .delete(sourceImportRun)
    .where(
      inArray(
        sourceImportRun.importId,
        tx.select({ id: sourceImport.id }).from(sourceImport).where(theirs)
      )
    )
  await tx.delete(sourceImport).where(theirs)
}
