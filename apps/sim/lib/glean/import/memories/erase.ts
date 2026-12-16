import { outboxEvent } from '@sim/db/schema'
import { and, eq, ne, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { MEMORY_CLEANUP_EVENT } from '@/lib/mothership/memories/cleanup-event'

/**
 * Whether what Sim remembered of the person is still to be erased from this worker, which leaving
 * the organization asks for and which can take a while. Anything saved before it runs would go with
 * it. One that failed for good counts too: until it is dealt with, it may yet run. Those that are
 * done are deleted in time, so this says that none is left and not that one succeeded.
 */
export async function isMemoryEraseOutstanding(
  tx: DbTransaction,
  { organizationId, userId }: GleanImportPerson,
  baseUrl: string
): Promise<boolean> {
  const target = sql`${outboxEvent.payload} -> 'request' -> 'target'`
  const isTheirs = sql`CASE ${target} ->> 'kind'
    WHEN 'organization_member' THEN ${target} ->> 'organizationId' = ${organizationId} AND ${target} ->> 'userId' = ${userId}
    WHEN 'private_owner' THEN ${target} ->> 'userId' = ${userId}
    WHEN 'organization' THEN ${target} ->> 'organizationId' = ${organizationId}
    ELSE false
  END`
  const [left] = await tx
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, MEMORY_CLEANUP_EVENT),
        ne(outboxEvent.status, 'completed'),
        sql`${outboxEvent.payload} ->> 'baseUrl' = ${baseUrl}`,
        isTheirs
      )
    )
    .limit(1)
  return left !== undefined
}
