import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { exportLogsContract } from '@/lib/api/contracts/logs'
import {
  defineInternalBinaryRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { formatCsvValue, toCsvLinePieces, toCsvRow } from '@/lib/core/utils/csv'
import { yieldWhenSliceExpires } from '@/lib/core/utils/event-loop'
import { exportLogsUseCase } from '@/lib/logs/application/export-logs'
import { logOperations } from '@/lib/logs/application/operations'
import type { LogExportRecord } from '@/lib/logs/export-rows'

const logger = createLogger('LogsExportAPI')

export const revalidate = 0

const HEADER = toCsvRow([
  'startedAt',
  'level',
  'workflow',
  'trigger',
  'durationMs',
  'costTotal',
  'workflowId',
  'executionId',
  'message',
  'traceSpans',
])

/**
 * The CSV bytes of `records`, pulled one piece at a time. One trace can serialize to tens of
 * megabytes, and escaping it in one run would hold the event loop for every other request on this
 * server; small rows share a slice.
 */
async function* csvChunks(records: AsyncGenerator<LogExportRecord>) {
  const encoder = new TextEncoder()
  yield encoder.encode(`${HEADER}\n`)
  for await (const record of records) {
    const pieces = toCsvLinePieces([
      formatCsvValue(record.startedAt),
      formatCsvValue(record.level),
      formatCsvValue(record.workflowName),
      formatCsvValue(record.trigger),
      formatCsvValue(record.totalDurationMs ?? ''),
      formatCsvValue(record.costTotal),
      formatCsvValue(record.workflowId ?? ''),
      formatCsvValue(record.executionId),
      formatCsvValue(record.message),
      formatCsvValue(record.traceSpans),
    ])
    for (const piece of pieces) {
      yield encoder.encode(piece)
      await yieldWhenSliceExpires()
    }
  }
}

/** A pull stream over `chunks` that reads nothing ahead and stops reading when cancelled. */
function pullStream(chunks: AsyncGenerator<Uint8Array>) {
  let cancelled = false
  return new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        try {
          const next = await chunks.next()
          if (cancelled) return
          if (next.done) {
            controller.close()
            return
          }
          controller.enqueue(next.value)
        } catch (error) {
          if (cancelled) return
          logger.error('Export stream error', { error: getErrorMessage(error) })
          controller.error(error)
        }
      },
      cancel: async () => {
        cancelled = true
        await chunks.return(undefined)
      },
    },
    { highWaterMark: 0 }
  )
}

/** GET /api/logs/export - The workspace's runs under the logs page's filters, as a CSV download. */
export const GET = defineInternalBinaryRoute({
  contract: exportLogsContract,
  auth: internalSessionAuth,
  operation: logOperations.export,
  rateLimit: internalRateLimits.none({ reason: 'Workspace member CSV download' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: exportLogsUseCase,
  present: ({ records }) => ({
    body: pullStream(csvChunks(records)),
    contentType: 'text/csv; charset=utf-8',
    contentDisposition: `attachment; filename="logs-${new Date().toISOString().replace(/[:.]/g, '-')}.csv"`,
    headers: { 'Cache-Control': 'no-cache' },
  }),
})
