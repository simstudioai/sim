import { dbReplica } from '@sim/db'
import { workflow, workflowExecutionLogs } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { and, desc, eq, lt, or, type SQL, sql } from 'drizzle-orm'
import { MATERIALIZE_CONCURRENCY } from '@/lib/core/utils/concurrency'
import { materializeExecutionDataForDisplay } from '@/lib/logs/execution/trace-store'
import { withheldSpendData } from '@/lib/logs/fetch-log-detail'
import type { LogFieldProjection } from '@/lib/logs/projection'

const logger = createLogger('LogExportRows')
const LOG_EXPORT_PAGE_SIZE = 100

/** One run as the CSV export writes it, with the viewer's projection already applied. */
export interface LogExportRecord {
  startedAt: Date
  level: string
  workflowName: string
  trigger: string
  totalDurationMs: number | null
  /** Blank when the viewer's group withholds spend. */
  costTotal: string
  workflowId: string | null
  executionId: string
  message: unknown
  /** The serialized trace spans, or blank when withheld or absent. */
  traceSpans: string
}

const selectColumns = {
  id: workflowExecutionLogs.id,
  workflowId: workflowExecutionLogs.workflowId,
  executionId: workflowExecutionLogs.executionId,
  level: workflowExecutionLogs.level,
  trigger: workflowExecutionLogs.trigger,
  startedAt: workflowExecutionLogs.startedAt,
  startedAtCursor: sql<string>`${workflowExecutionLogs.startedAt}::text`,
  totalDurationMs: workflowExecutionLogs.totalDurationMs,
  costTotal: workflowExecutionLogs.costTotal,
  executionData: workflowExecutionLogs.executionData,
  workflowName: sql<string>`COALESCE(${workflow.name}, 'Deleted Workflow')`,
}

/**
 * The runs matching `where`, newest first, read a page at a time as the consumer pulls them.
 *
 * Pages resume by `(startedAt, id)` rather than OFFSET, from the text form of `startedAt` so the
 * cursor keeps the column's microseconds. Each page's execution payloads are materialized in
 * bounded chunks, and nothing past the row being consumed is read, so a cancelled download stops
 * reading. `where` must already carry the workspace predicate.
 */
export async function* readLogExportRecords(params: {
  where: SQL
  workspaceId: string
  viewerUserId: string
  projection: LogFieldProjection
}): AsyncGenerator<LogExportRecord> {
  const { where, workspaceId, viewerUserId, projection } = params
  let cursor: { startedAt: string; id: string } | null = null
  while (true) {
    const cursorCondition: SQL | undefined = cursor
      ? or(
          lt(workflowExecutionLogs.startedAt, sql`${cursor.startedAt}::timestamp`),
          and(
            eq(workflowExecutionLogs.startedAt, sql`${cursor.startedAt}::timestamp`),
            lt(workflowExecutionLogs.id, cursor.id)
          )
        )
      : undefined
    const rows = await dbReplica
      .select(selectColumns)
      .from(workflowExecutionLogs)
      .leftJoin(workflow, eq(workflowExecutionLogs.workflowId, workflow.id))
      .where(and(where, cursorCondition))
      .orderBy(desc(workflowExecutionLogs.startedAt), desc(workflowExecutionLogs.id))
      .limit(LOG_EXPORT_PAGE_SIZE)

    if (!rows.length) return

    for (let chunkStart = 0; chunkStart < rows.length; chunkStart += MATERIALIZE_CONCURRENCY) {
      const chunk = rows.slice(chunkStart, chunkStart + MATERIALIZE_CONCURRENCY)
      const materialized = await mapWithConcurrency(chunk, MATERIALIZE_CONCURRENCY, (row) =>
        materializeExecutionDataForDisplay(row.executionData as Record<string, unknown> | null, {
          workspaceId,
          workflowId: row.workflowId,
          executionId: row.executionId,
          userId: viewerUserId,
        })
      )

      for (let index = 0; index < chunk.length; index++) {
        const row = chunk[index]
        const executionData = projection.hideCostInfo
          ? withheldSpendData(materialized[index])
          : materialized[index]
        let message: unknown = ''
        let traceSpans = ''
        try {
          /**
           * `finalOutput` is one of the payloads the log-detail projection deletes for this
           * viewer, so exporting it here would hand back in bulk exactly what the detail view
           * withholds one run at a time.
           */
          if (executionData.finalOutput && !projection.hideTraceSpans) {
            message =
              typeof executionData.finalOutput === 'string'
                ? executionData.finalOutput
                : (JSON.stringify(executionData.finalOutput) ?? '')
          }
          if (executionData.message) message = executionData.message
          /**
           * The same projection the log detail applies. A group that withholds trace spans in
           * the UI would otherwise hand them over in bulk here, the larger disclosure of the two.
           */
          if (executionData.traceSpans && !projection.hideTraceSpans) {
            traceSpans = JSON.stringify(executionData.traceSpans) ?? ''
          }
        } catch (rowError) {
          logger.warn('Skipping unserializable execution data for export row', {
            executionId: row.executionId,
            error: getErrorMessage(rowError),
          })
        }
        yield {
          startedAt: row.startedAt,
          level: row.level,
          workflowName: row.workflowName,
          trigger: row.trigger,
          totalDurationMs: row.totalDurationMs,
          costTotal: projection.hideCostInfo ? '' : (row.costTotal ?? ''),
          workflowId: row.workflowId,
          executionId: row.executionId,
          message,
          traceSpans,
        }
      }
    }

    const last = rows.at(-1)
    if (!last || rows.length < LOG_EXPORT_PAGE_SIZE) return
    cursor = { startedAt: last.startedAtCursor, id: last.id }
  }
}
