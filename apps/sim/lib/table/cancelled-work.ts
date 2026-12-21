import { createLogger } from '@sim/logger'
import { appendTableEvent, type TableEvent } from '@/lib/table/events'
import type { CancelledCellMarker } from '@/lib/table/rows/executions'

const logger = createLogger('TableCancelledWork')

/** A run dispatch that a direct write cancelled, with what its terminal event carries. */
export interface CancelledDispatch {
  id: string
  tableId: string
  scope: unknown
  cursor: number
  mode: string
  isManualRun: boolean
}

/**
 * Publishes the terminal events for table work that a direct write cancelled, so collaborators
 * stop seeing it as in flight. These are the events `markActiveDispatchesCancelled` and the cell
 * writers publish, so the client reconciles exactly as it does for a Stop.
 *
 * After the commit, never inside it: an event announcing a rollback would be a lie, and the event
 * log is not transactional. Failures are logged rather than raised; the work is already stopped,
 * and the periodic refetch is the backstop.
 */
export async function announceCancelledTableWork(
  dispatches: readonly CancelledDispatch[],
  markers: readonly CancelledCellMarker[],
  /** What cancelled the work, for the log. */
  cause: string
): Promise<void> {
  const events = [
    ...dispatches.map((dispatch) =>
      appendTableEvent({
        kind: 'dispatch' as const,
        tableId: dispatch.tableId,
        dispatchId: dispatch.id,
        status: 'cancelled' as const,
        scope: (dispatch.scope ?? undefined) as Extract<TableEvent, { kind: 'dispatch' }>['scope'],
        cursor: dispatch.cursor,
        mode: dispatch.mode as 'all' | 'incomplete' | 'new',
        isManualRun: dispatch.isManualRun,
      })
    ),
    ...markers.map((marker) =>
      appendTableEvent({
        kind: 'cell' as const,
        tableId: marker.tableId,
        rowId: marker.rowId,
        groupId: marker.groupId,
        status: 'cancelled' as const,
        executionId: null,
        jobId: null,
        error: 'Cancelled',
      })
    ),
  ]
  const results = await Promise.allSettled(events)
  const failed = results.filter((result) => result.status === 'rejected').length
  if (failed > 0) {
    logger.warn('Some table cancellation events were not published', { cause, failed })
  }
}
