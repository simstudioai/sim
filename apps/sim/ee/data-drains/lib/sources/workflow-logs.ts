import { workflowExecutionLogs } from '@sim/db/schema'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { and, inArray, isNotNull } from 'drizzle-orm'
import { DATA_DRAIN_LIMITS } from '@/ee/data-drains/lib/limits'
import {
  decodeTimeCursor,
  encodeTimeCursor,
  timeCursorOrderBy,
  timeCursorPredicate,
  timeCursorStabilityBound,
} from '@/ee/data-drains/lib/sources/cursor'
import {
  readBoundedSourcePage,
  withExecutionData,
  workspaceInOrganization,
} from '@/ee/data-drains/lib/sources/helpers'
import type { Cursor, DrainRow, DrainSource, SourcePageInput } from '@/ee/data-drains/lib/types'

type WorkflowLogRow = Omit<typeof workflowExecutionLogs.$inferSelect, 'cost'> & DrainRow

/**
 * Cursors on `endedAt` (terminal timestamp) rather than `startedAt`. A running
 * row's mutable fields (`endedAt`, `status`, `totalDurationMs`, `executionData`)
 * would otherwise be exported mid-flight and never re-emitted with their final
 * values. Filtering on `endedAt IS NOT NULL` guarantees rows are immutable
 * once visible to the drain.
 */
async function* pages(input: SourcePageInput): AsyncIterable<WorkflowLogRow[]> {
  let cursor = decodeTimeCursor(input.cursor)
  while (!input.signal.aborted) {
    const cursorClause = timeCursorPredicate(
      workflowExecutionLogs.endedAt,
      workflowExecutionLogs.id,
      cursor
    )

    const orderBy = timeCursorOrderBy(workflowExecutionLogs.endedAt, workflowExecutionLogs.id)
    const rows = await readBoundedSourcePage({
      table: workflowExecutionLogs,
      idColumn: workflowExecutionLogs.id,
      condition: and(
        workspaceInOrganization(workflowExecutionLogs.workspaceId, input.organizationId),
        isNotNull(workflowExecutionLogs.endedAt),
        timeCursorStabilityBound(workflowExecutionLogs.endedAt),
        cursorClause
      ),
      orderBy,
      chunkSize: input.chunkSize,
      read: (tx, ids) =>
        tx
          .select()
          .from(workflowExecutionLogs)
          .where(inArray(workflowExecutionLogs.id, ids))
          .orderBy(...orderBy),
    })

    if (rows.length === 0) return

    yield await mapWithConcurrency(rows, 2, (row) => withExecutionData(row, row.workflowId))
    const last = rows[rows.length - 1]
    cursor = { ts: last.endedAt!.toISOString(), id: last.id }
    if (rows.length < Math.min(input.chunkSize, DATA_DRAIN_LIMITS.pageRows)) return
  }
}

export const workflowLogsSource: DrainSource<WorkflowLogRow> = {
  type: 'workflow_logs',
  displayName: 'Workflow execution logs',
  pages,
  serialize(row) {
    return {
      id: row.id,
      executionId: row.executionId,
      workflowId: row.workflowId,
      workspaceId: row.workspaceId,
      stateSnapshotId: row.stateSnapshotId,
      deploymentVersionId: row.deploymentVersionId,
      level: row.level,
      status: row.status,
      trigger: row.trigger,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
      totalDurationMs: row.totalDurationMs,
      executionData: row.executionData,
      // cost_total projection of the usage_log ledger (not the deprecated jsonb).
      cost: row.costTotal != null ? { total: Number(row.costTotal) } : null,
      files: row.files,
      createdAt: row.createdAt.toISOString(),
    }
  },
  cursorAfter(row): Cursor {
    return encodeTimeCursor({ ts: row.endedAt!.toISOString(), id: row.id })
  },
}
