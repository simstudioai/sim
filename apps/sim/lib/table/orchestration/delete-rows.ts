import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { dispatchBackgroundTask } from '@/lib/core/async-jobs/background-task'
import { markTableDeleteFailed, runTableDelete } from '@/lib/table/delete-runner'
import { markTableJobRunning, releaseJobClaim } from '@/lib/table/jobs/service'
import type { Filter, TableDefinition, TableDeleteJobPayload } from '@/lib/table/types'
import type { tableDeleteTask } from '@/background/table-delete'

const logger = createLogger('TableDeleteAsync')

/**
 * Starts the background delete of a table's rows and records who asked for it: the job runs apart
 * from the request, and rows it deletes stay deleted even when it later fails. Resolves `null` when
 * another job holds the table's one write-job slot.
 */
export async function startTableRowsDelete(params: {
  table: TableDefinition
  userId: string
  filter?: Filter
  excludeRowIds?: string[]
  /** The caller's own count of the matching rows, for display. */
  estimatedCount?: number
}): Promise<string | null> {
  const { table, userId, filter, excludeRowIds, estimatedCount } = params
  const { id: tableId, workspaceId } = table

  // Rows inserted after this instant are spared (created_at <= cutoff in the worker).
  const cutoff = new Date()

  // Atomically claim the job slot — one background job per table, so this also blocks while an
  // import is in flight (and vice versa). The scope is persisted to the job's payload so read
  // paths can mask the doomed rows while the job runs (see `pendingDeleteMask`).
  const jobId = generateId()
  const payload: TableDeleteJobPayload = {
    filter,
    excludeRowIds,
    cutoff: cutoff.toISOString(),
    // Clamp the client's display estimate to reality so a stale/bogus value
    // can't drive counts negative or hide more than the table holds.
    ...(estimatedCount != null ? { doomedCount: Math.min(estimatedCount, table.rowCount) } : {}),
  }
  if (!(await markTableJobRunning(tableId, jobId, 'delete', payload))) return null

  // Trigger.dev may retry the delete — safe: the keyset + cutoff walk just deletes whatever remains.
  try {
    await dispatchBackgroundTask<typeof tableDeleteTask>(
      'table-delete',
      { jobId, tableId, workspaceId, filter, excludeRowIds, cutoff: cutoff.toISOString() },
      {
        runInProcess: (payload) =>
          runTableDelete({ ...payload, cutoff }).catch(async (error) => {
            // No retry machinery on the detached path — fail the job immediately.
            await markTableDeleteFailed(tableId, jobId, error)
            throw error
          }),
        trigger: { tags: [`tableId:${tableId}`, `jobId:${jobId}`] },
      }
    )
  } catch (error) {
    // A failed dispatch must not leave a ghost `running` job holding the
    // table's one-write-job slot until the stale-job janitor fires.
    await releaseJobClaim(tableId, jobId).catch(() => {})
    throw error
  }

  recordAudit({
    workspaceId,
    actorId: userId,
    action: AuditAction.TABLE_UPDATED,
    resourceType: AuditResourceType.TABLE,
    resourceId: tableId,
    resourceName: table.name,
    description: `Started deleting ${filter ? 'the rows matching a filter' : 'all rows'} from table "${table.name}"`,
    metadata: {
      op: 'bulk_delete',
      jobId,
      filtered: Boolean(filter),
      excludedRowCount: excludeRowIds?.length ?? 0,
      tableRowCount: table.rowCount,
      ...(payload.doomedCount !== undefined ? { estimatedRowCount: payload.doomedCount } : {}),
    },
  })
  logger.info('Async row delete started', {
    tableId,
    jobId,
    hasFilter: Boolean(filter),
    excluded: excludeRowIds?.length ?? 0,
  })
  return jobId
}
