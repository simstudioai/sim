import { retryTransientBatch } from '@sim/db/script-migrations/retry'
import type { ScriptMigration } from '@sim/db/script-migrations/types'
import { createLogger } from '@sim/logger'
import type { Sql } from 'postgres'

const logger = createLogger('MarkStandInWorkflowOwners', { enabled: true, logLevel: 'INFO' })

interface Batch {
  read: number
  marked: number
  lastId: string
}

/**
 * Marks the next workflows after `afterId`, by id. Each update rechecks the owner, so a workflow
 * handed over by a running server meanwhile keeps what that server wrote.
 */
async function markBatch(sql: Sql, afterId: string, batchSize: number): Promise<Batch | undefined> {
  const [batch] = await sql<Batch[]>`
    WITH page AS MATERIALIZED (
      SELECT id, user_id, owner_is_stand_in
      FROM workflow
      WHERE id > ${afterId}
      ORDER BY id
      LIMIT ${batchSize}
    ), marked AS (
      UPDATE workflow
      SET owner_is_stand_in = true
      FROM page
      CROSS JOIN LATERAL (
        SELECT actor_id FROM audit_log
        WHERE audit_log.resource_type = 'workflow'
          AND audit_log.resource_id = page.id
          AND audit_log.action IN ('workflow.created', 'workflow.duplicated')
        ORDER BY date_trunc('milliseconds', audit_log.created_at), audit_log.id
        LIMIT 1
      ) AS made
      WHERE workflow.id = page.id
        AND workflow.user_id = page.user_id
        AND NOT page.owner_is_stand_in
        AND made.actor_id IS DISTINCT FROM page.user_id
      RETURNING workflow.id
    )
    SELECT count(*)::int AS read, (SELECT count(*)::int FROM marked) AS marked,
      max(id) AS "lastId"
    FROM page
    HAVING count(*) > 0
  `
  return batch
}

/**
 * Marks the workflows whose creation entry in the audit log names someone other than their owner, or
 * nobody (a workspace API key). Without such an entry the maker is unknown and the owner stands:
 * marking a real author would break their deployed workflows.
 */
export async function markStandInWorkflowOwners(
  sql: Sql,
  { batchSize = 2_000 }: { batchSize?: number } = {}
): Promise<{ read: number; marked: number }> {
  const result = { read: 0, marked: 0 }
  let afterId = ''
  for (;;) {
    const batch = await retryTransientBatch(() => markBatch(sql, afterId, batchSize))
    if (!batch) return result
    result.read += batch.read
    result.marked += batch.marked
    afterId = batch.lastId
  }
}

export const markStandInWorkflowOwnersMigration: ScriptMigration = {
  name: '0044_mark_stand_in_workflow_owners',
  async up(sql) {
    logger.info('Stand-in workflow owners marked', { ...(await markStandInWorkflowOwners(sql)) })
  },
}
