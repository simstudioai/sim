import { sourceImport, sourceImportItem, sourceImportRun } from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { runUnfinished } from '@/lib/source-import/unfinished'

/**
 * What leaving an organization does to a person's imports there, from every source: they stop, and
 * their records are deleted later, unless the person comes back. Until then an item they deleted in
 * Sim stays deleted and nothing comes over twice. Memories are the exception: leaving erases them,
 * so their records go at once and someone who returns starts over with them. Runs in the transaction
 * that ends the membership, and takes the runs first, as their workers do.
 */
export async function stopMemberImports(
  tx: DbTransaction,
  { organizationId, userId }: { organizationId: string; userId: string }
): Promise<void> {
  const theirs = and(
    eq(sourceImport.organizationId, organizationId),
    eq(sourceImport.userId, userId)
  )
  const now = new Date()
  await tx
    .update(sourceImportRun)
    .set({ status: 'canceled', completedAt: now })
    .where(
      and(
        inArray(
          sourceImportRun.importId,
          tx.select({ id: sourceImport.id }).from(sourceImport).where(theirs)
        ),
        runUnfinished
      )
    )
  await tx
    .update(sourceImport)
    .set({ keepImporting: false, nextRunAt: null, ownerLeftAt: now, updatedAt: now })
    .where(theirs)
  await tx
    .delete(sourceImportItem)
    .where(
      and(
        inArray(
          sourceImportItem.importId,
          tx.select({ id: sourceImport.id }).from(sourceImport).where(theirs)
        ),
        eq(sourceImportItem.kind, 'memory')
      )
    )
}
