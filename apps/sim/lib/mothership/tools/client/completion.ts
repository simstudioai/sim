import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { backoffWithJitter } from '@sim/utils/retry'
import type {
  AsyncCompletionData,
  AsyncConfirmationStatus,
} from '@/lib/mothership/async-runs/lifecycle'
import { COPILOT_CONFIRM_API_PATH } from '@/lib/mothership/constants'
import { traceparentHeader } from '@/lib/mothership/tools/client/trace-context'

const logger = createLogger('CopilotClientToolCompletion')
const COMPLETION_REPORT_ATTEMPT_TIMEOUT_MS = 15_000

export class CompletionReportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CompletionReportError'
  }
}

async function fetchCompletion(input: RequestInfo | URL, init: RequestInit): Promise<Response> {
  init.signal?.throwIfAborted()
  const controller = new AbortController()
  const timeout = setTimeout(() => {
    controller.abort(new DOMException('Completion report timed out', 'TimeoutError'))
  }, COMPLETION_REPORT_ATTEMPT_TIMEOUT_MS)
  try {
    return await fetch(input, {
      ...init,
      signal: init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal,
    })
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Whether a delivery attempt needs no retry: the server took it, or answered 409 because the
 * desktop app holds the call and only its own result settles it.
 */
function isSettledDelivery(response: Response, toolCallId: string): boolean {
  if (response.ok) return true
  if (response.status !== 409) return false
  logger.info('Client tool completion was not needed: another reporter holds the call', {
    toolCallId,
  })
  return true
}

/** Whether a delivered result was taken, or found the call already settled by someone else. */
async function deliveryOutcome(response: Response): Promise<{ alreadySettled: boolean }> {
  if (!response.ok) return { alreadySettled: true }
  const body: unknown = await response.json().catch(() => null)
  return { alreadySettled: isRecordLike(body) && body.alreadySettled === true }
}

/**
 * Persist a client-executed tool result and wake the server-side async waiter.
 * Shared by workflow execution and desktop-native client tools. `alreadySettled` reports a result
 * that arrived after the call was settled (or is held by the desktop app), so it was not taken.
 */
export async function reportClientToolCompletion(
  toolCallId: string,
  status: AsyncConfirmationStatus,
  message?: string,
  data?: AsyncCompletionData,
  executionId?: string,
  signal?: AbortSignal,
  maxAttempts = 5
): Promise<{ alreadySettled: boolean }> {
  const basePayload = {
    toolCallId,
    ...(executionId ? { executionId } : {}),
    status,
    message: message || (status === 'success' ? 'Tool completed' : 'Tool failed'),
    ...(data !== undefined ? { data } : {}),
  }
  const send = async (body: string) =>
    fetchCompletion(COPILOT_CONFIRM_API_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...traceparentHeader() },
      body,
      signal,
    })

  const body = JSON.stringify(basePayload)
  const largePayloadThreshold = 10 * 1024 * 1024
  const bodySize = new Blob([body]).size
  let lastError: Error | null = null

  // A lost confirmation strands the server-side waiter forever (the turn shows
  // the tool as running indefinitely), so ride out multi-second network blips:
  // by default five bounded 15-second attempts with jittered exponential backoff.
  // The confirm endpoint claims each resume exactly once, so duplicate deliveries
  // from retries are discarded server-side.
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    signal?.throwIfAborted()
    try {
      const response = await send(body)
      if (isSettledDelivery(response, toolCallId)) return deliveryOutcome(response)

      if (isRecordLike(data) && bodySize > largePayloadThreshold) {
        const { logs: _logs, ...dataWithoutLogs } = data
        logger.warn('Completion failed with large payload, retrying without logs', {
          toolCallId,
          status: response.status,
          bodySize,
        })
        const retryResponse = await send(
          JSON.stringify({
            toolCallId,
            ...(executionId ? { executionId } : {}),
            status,
            message: message || (status === 'success' ? 'Tool completed' : 'Tool failed'),
            data: dataWithoutLogs,
          })
        )
        if (isSettledDelivery(retryResponse, toolCallId)) return deliveryOutcome(retryResponse)
        lastError = new Error(`Completion retry failed with status ${retryResponse.status}`)
      } else {
        lastError = new Error(`Completion failed with status ${response.status}`)
      }
    } catch (error) {
      if (signal?.aborted) throw error
      lastError = toError(error)
    }

    if (attempt < maxAttempts) {
      await interruptibleSleep(backoffWithJitter(attempt, null), signal)
    }
  }

  logger.error('Client tool completion failed after retries', {
    toolCallId,
    error: lastError?.message,
  })
  throw new CompletionReportError(lastError?.message ?? 'Failed to report tool completion')
}

/**
 * Makes one unload-safe attempt to deliver a compact terminal result. The
 * caller must keep the serialized payload below the browser's keepalive quota.
 */
export async function reportClientToolCompletionOnPageExit(
  toolCallId: string,
  status: AsyncConfirmationStatus,
  message: string,
  data?: AsyncCompletionData,
  signal?: AbortSignal
): Promise<void> {
  // boundary-raw-fetch: keepalive is required so a terminal desktop result survives page unload
  const response = await fetchCompletion(COPILOT_CONFIRM_API_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...traceparentHeader() },
    body: JSON.stringify({
      toolCallId,
      status,
      message,
      ...(data !== undefined ? { data } : {}),
    }),
    keepalive: true,
    signal,
  })
  if (!isSettledDelivery(response, toolCallId)) {
    throw new CompletionReportError(`Page-exit completion failed with status ${response.status}`)
  }
}
