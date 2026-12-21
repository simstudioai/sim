import { db } from '@sim/db'
import { member, sourceImport } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, asc, eq, lt, sql } from 'drizzle-orm'
import {
  acquireOrgMembershipLock,
  acquireSharedOrganizationMutationLock,
} from '@/lib/billing/organizations/membership'
import { departedCutoff } from '@/lib/meetings/retention'

const logger = createLogger('ImportDepartures')

/** One person's records go at a time, and they can be many, so a sweep takes only a few people. */
const DEPARTURES_PER_SWEEP = 20

/**
 * Deletes the import records, from every source, of people who left their organization as long ago
 * as the meetings of someone who left are kept. What was imported is not touched. Nobody can return
 * while it is decided, and the records of someone who has are kept, and no longer due.
 */
export async function deleteDepartedImports(now: Date): Promise<number> {
  const cutoff = departedCutoff(now)
  const due = await db
    .select({
      id: sourceImport.id,
      organizationId: sourceImport.organizationId,
      // Only people leave.
      userId: sql<string>`${sourceImport.userId}`,
    })
    .from(sourceImport)
    .where(lt(sourceImport.ownerLeftAt, cutoff))
    .orderBy(asc(sourceImport.ownerLeftAt))
    .limit(DEPARTURES_PER_SWEEP)
  let deleted = 0
  for (const { id, organizationId, userId } of due) {
    try {
      const gone = await db.transaction(async (tx) => {
        await acquireSharedOrganizationMutationLock(tx, organizationId)
        /** Directory and SSO admissions hold the organization lock shared too; this orders them. */
        await acquireOrgMembershipLock(tx, userId, organizationId)
        const [returned] = await tx
          .select({ id: member.id })
          .from(member)
          .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
        /** They may have left again since the list was read, which starts the time over. */
        const stillDue = and(eq(sourceImport.id, id), lt(sourceImport.ownerLeftAt, cutoff))
        if (returned) {
          await tx.update(sourceImport).set({ ownerLeftAt: null }).where(stillDue)
          return []
        }
        return tx.delete(sourceImport).where(stillDue).returning({ id: sourceImport.id })
      })
      deleted += gone.length
    } catch (error) {
      logger.error('Import records of someone who left were not deleted', {
        importId: id,
        error: getErrorMessage(error),
      })
    }
  }
  return deleted
}
