import { SpanStatusCode, trace } from '@opentelemetry/api'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { closeSearchAnswer } from '@/lib/billing/search-requests/record'
import type { SearchRequestResult } from '@/lib/billing/search-requests/types'
import { updateRunStatus } from '@/lib/mothership/async-runs/repository'
import {
  MothershipStreamV1CompletionStatus,
  MothershipStreamV1EventType,
} from '@/lib/mothership/generated/mothership-stream-v1'
import { CopilotFinalizeOutcome } from '@/lib/mothership/observability/trace-attribute-values'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import type { StreamWriter } from '@/lib/mothership/request/session'
import { StreamControllerSupersededError } from '@/lib/mothership/request/session/controller-lease'
import { RequestTraceOutcome } from '@/lib/mothership/request/trace'
import type { OrchestratorResult } from '@/lib/mothership/request/types'

const logger = createLogger('CopilotStreamFinalize')
const getTracer = () => trace.getTracer('sim-copilot-finalize', '1.0.0')

// Single finalization path. `outcome` is the caller's resolved verdict
// so we don't have to re-derive cancel vs error from raw signals.
export async function finalizeStream(
  result: OrchestratorResult,
  publisher: StreamWriter,
  runId: string,
  outcome: RequestTraceOutcome,
  requestId: string
): Promise<void> {
  const spanOutcome =
    outcome === RequestTraceOutcome.cancelled
      ? CopilotFinalizeOutcome.Aborted
      : outcome === RequestTraceOutcome.success
        ? CopilotFinalizeOutcome.Success
        : CopilotFinalizeOutcome.Error
  const span = getTracer().startSpan(TraceSpan.CopilotFinalizeStream, {
    attributes: {
      [TraceAttr.CopilotFinalizeOutcome]: spanOutcome,
      [TraceAttr.RunId]: runId,
      [TraceAttr.RequestId]: requestId,
      [TraceAttr.CopilotResultToolCalls]: result.toolCalls?.length ?? 0,
      [TraceAttr.CopilotResultContentBlocks]: result.contentBlocks?.length ?? 0,
      [TraceAttr.CopilotResultContentLength]: result.content?.length ?? 0,
      [TraceAttr.CopilotPublisherSawComplete]: publisher.sawComplete,
      [TraceAttr.CopilotPublisherClientDisconnected]: publisher.clientDisconnected,
    },
  })
  try {
    if (outcome === RequestTraceOutcome.cancelled) {
      await handleAborted(result, publisher, runId, requestId)
    } else if (outcome === RequestTraceOutcome.error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: result.error || 'orchestration failed',
      })
      await handleError(result, publisher, runId, requestId)
    } else {
      await handleSuccess(publisher, runId, requestId)
    }
    // Successful + cancelled paths fall through as status-unset → set
    // OK so dashboards don't show "incomplete" for normal terminals.
    if (outcome !== RequestTraceOutcome.error) {
      span.setStatus({ code: SpanStatusCode.OK })
    }
  } catch (error) {
    span.recordException(toError(error))
    span.setStatus({ code: SpanStatusCode.ERROR, message: 'finalize threw' })
    throw error
  } finally {
    span.end()
  }
}

async function handleAborted(
  result: OrchestratorResult,
  publisher: StreamWriter,
  runId: string,
  requestId: string
): Promise<void> {
  const partialContentLen = result.content?.length ?? 0
  const toolCallCount = result.toolCalls?.length ?? 0
  const blockCount = result.contentBlocks?.length ?? 0
  logger.info('Stream aborted by explicit stop', {
    requestId,
    partialContentLen,
    toolCallCount,
    blockCount,
  })
  await publishThenSettle(
    publisher,
    async () => {
      if (publisher.sawComplete) return
      const partialContent = result.content || undefined
      await publisher.publish({
        type: MothershipStreamV1EventType.complete,
        payload: {
          status: MothershipStreamV1CompletionStatus.cancelled,
          ...(partialContent ? { partialContent } : {}),
          ...(partialContentLen ? { partialContentLen } : {}),
          ...(toolCallCount ? { toolCallCount } : {}),
        },
      })
    },
    () =>
      loggedRunStatusUpdate(
        runId,
        MothershipStreamV1CompletionStatus.cancelled,
        requestId,
        { completedAt: new Date() },
        publisher.controllerToken
      )
  )
}

async function handleError(
  result: OrchestratorResult,
  publisher: StreamWriter,
  runId: string,
  requestId: string
): Promise<void> {
  const errorMessage =
    result.error ||
    result.errors?.[0] ||
    'An unexpected error occurred while processing the response.'

  // Persist whatever was generated before the failure, exactly like an abort —
  // a transient provider error (e.g. overloaded) shouldn't discard the partial
  // assistant output the user already saw streaming.
  const partialContent = result.content || undefined
  const partialContentLen = result.content?.length ?? 0
  const toolCallCount = result.toolCalls?.length ?? 0

  if (publisher.clientDisconnected) {
    logger.info('Stream failed after client disconnect', { requestId, error: errorMessage })
  }
  logger.error('Orchestration returned failure', {
    requestId,
    error: errorMessage,
    partialContentLen,
    toolCallCount,
  })

  // `message` and `error` carry the diagnostic; only copy written for people rides in
  // `displayMessage`, so the chat shows it or its fixed fallback, live and after a reload alike.
  await publishThenSettle(
    publisher,
    async () => {
      await publisher.publish({
        type: MothershipStreamV1EventType.error,
        payload: {
          message: errorMessage,
          error: errorMessage,
          ...(result.displayError
            ? { displayMessage: result.displayError, data: { displayMessage: result.displayError } }
            : {}),
          ...(result.errorCode ? { code: result.errorCode } : {}),
        },
      })
      if (publisher.sawComplete) return
      await publisher.publish({
        type: MothershipStreamV1EventType.complete,
        payload: {
          status: MothershipStreamV1CompletionStatus.error,
          ...(partialContent ? { partialContent } : {}),
          ...(partialContentLen ? { partialContentLen } : {}),
          ...(toolCallCount ? { toolCallCount } : {}),
        },
      })
    },
    () =>
      loggedRunStatusUpdate(
        runId,
        MothershipStreamV1CompletionStatus.error,
        requestId,
        { completedAt: new Date(), error: errorMessage },
        publisher.controllerToken
      )
  )
}

async function handleSuccess(
  publisher: StreamWriter,
  runId: string,
  requestId: string
): Promise<void> {
  await publishThenSettle(
    publisher,
    async () => {
      if (publisher.sawComplete) return
      await publisher.publish({
        type: MothershipStreamV1EventType.complete,
        payload: { status: MothershipStreamV1CompletionStatus.complete },
      })
    },
    () =>
      loggedRunStatusUpdate(
        runId,
        MothershipStreamV1CompletionStatus.complete,
        requestId,
        { completedAt: new Date() },
        publisher.controllerToken
      )
  )
}

/**
 * Publishes the terminal events, then records the run's terminal status even if
 * publishing failed, since nothing else settles a run. A controller superseded
 * while publishing leaves the run to its successor instead.
 */
async function publishThenSettle(
  publisher: StreamWriter,
  publish: () => Promise<void>,
  settle: () => Promise<void>
): Promise<void> {
  try {
    await publish()
    await publisher.flush()
  } catch (error) {
    if (!(error instanceof StreamControllerSupersededError)) await settle()
    throw error
  }
  await settle()
}

/** How a finished run ends the Search answer it wrote, when it wrote one. */
const SEARCH_ANSWER_OUTCOMES: Partial<
  Record<Parameters<typeof updateRunStatus>[1], SearchRequestResult>
> = { complete: 'success', error: 'error', cancelled: 'cancelled' }

async function loggedRunStatusUpdate(
  runId: string,
  status: Parameters<typeof updateRunStatus>[1],
  requestId: string,
  updates: Parameters<typeof updateRunStatus>[2] = {},
  controllerToken?: string
): Promise<void> {
  try {
    const run = await updateRunStatus(runId, status, updates, controllerToken)
    const outcome = SEARCH_ANSWER_OUTCOMES[status]
    if (run && outcome) await closeSearchAnswer(run.streamId, outcome)
  } catch (error) {
    logger.warn(`Failed to update run status to ${status}`, {
      requestId,
      runId,
      error: toError(error).message,
    })
  }
}
