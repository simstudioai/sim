import { isRecordLike } from '@sim/utils/object'
import {
  ASYNC_TOOL_CONFIRMATION_STATUS,
  type AsyncTerminalCompletionSnapshot,
} from '@/lib/mothership/async-runs/lifecycle'
import { getAsyncToolCall } from '@/lib/mothership/async-runs/repository'
import { waitForClientToolCompletion } from '@/lib/mothership/request/tools/client'
import { sealClientToolSettlement } from '@/lib/mothership/request/tools/client-completion-seal.server'
import { settleClientToolCall } from '@/lib/mothership/request/tools/client-settlement.server'
import {
  readWaitForUserOutcome,
  type WaitForUserAnswer,
  type WaitForUserOutcome,
  waitForUserSeconds,
} from '@/lib/mothership/tools/wait-for-user'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/** Long enough to read an answer that landed as the wait ran out. */
const LATE_ANSWER_READ_MS = 5_000

/** The agent-facing result for an answer, or for a wait that ran out after `seconds`. */
function waitForUserOutcome(
  answer: WaitForUserAnswer | 'timeout',
  seconds: number
): WaitForUserOutcome {
  if (answer === 'timeout') {
    const minutes = Math.max(1, Math.round(seconds / 60))
    return {
      outcome: 'timeout',
      instruction: `The user did not respond within ${minutes} minute${minutes === 1 ? '' : 's'}. Don't wait for this blocker again in this turn. Finish any work that doesn't need it, then end your turn saying exactly what is blocked and that the user can finish it and reply to continue.`,
    }
  }
  if (answer.answer === 'message') return { outcome: 'message', userMessage: answer.message }
  return {
    outcome: 'done',
    instruction:
      "The user says they finished. Take a fresh snapshot to confirm the blocker is gone before continuing; don't assume it worked.",
  }
}

/** Reads what the chat reported; anything else a client sends counts as Done. */
function parseWaitForUserAnswer(data: unknown): WaitForUserAnswer {
  return isRecordLike(data) && data.answer === 'message' && typeof data.message === 'string'
    ? { answer: 'message', message: data.message }
    : { answer: 'done' }
}

/**
 * The agent-facing result for what the chat reported. A failure or cancel passes through, as
 * does a result this side already wrote (a timeout read back).
 */
function answered(
  completion: AsyncTerminalCompletionSnapshot,
  seconds: number
): AsyncTerminalCompletionSnapshot {
  if (completion.status !== ASYNC_TOOL_CONFIRMATION_STATUS.success) return completion
  if (readWaitForUserOutcome(completion.data)) return completion
  const outcome = waitForUserOutcome(parseWaitForUserAnswer(completion.data), seconds)
  return { status: completion.status, message: outcome.outcome, data: outcome }
}

interface WaitForUserAnswerOptions {
  toolCallId: string
  runId?: string
  userId: string
  args: unknown
  /** The most the call's deadline leaves for the wait. */
  timeoutMs: number
  abortSignal?: AbortSignal
  registry?: ResolvedSecretTraceRegistry
}

/**
 * Holds a `wait_for_user` call until the chat answers it (Done or a message) or its own timeout
 * passes. A timeout settles the call here, durably, so a Done pressed afterwards finds it
 * settled; an answer that wins that race is read back instead. The run is parked meanwhile, so
 * the wait costs no model tokens. Null when the wait was aborted.
 */
export async function waitForUserAnswer({
  args,
  timeoutMs,
  ...wait
}: WaitForUserAnswerOptions): Promise<AsyncTerminalCompletionSnapshot | null> {
  const seconds = waitForUserSeconds(args)
  const completion = await waitForClientToolCompletion({
    ...wait,
    timeoutMs: Math.min(timeoutMs, seconds * 1000),
  })
  if (completion) return answered(completion, seconds)
  if (wait.abortSignal?.aborted) return null

  const timedOut = waitForUserOutcome('timeout', seconds)
  const { toolCallId, runId, userId } = wait
  // Stored the way the chat's own answer is, so a takeover that re-reads the call can restore it.
  const stored = runId
    ? await sealClientToolSettlement((await getAsyncToolCall(toolCallId))?.result, {
        toolCallId,
        runId,
        userId,
        message: timedOut.outcome,
        data: timedOut,
      })
    : timedOut
  const settled = await settleClientToolCall({
    toolCallId,
    status: ASYNC_TOOL_CONFIRMATION_STATUS.success,
    message: timedOut.outcome,
    data: stored,
    guard: { kind: 'open' },
  })
  if (settled === 'updated') {
    return {
      status: ASYNC_TOOL_CONFIRMATION_STATUS.success,
      message: timedOut.outcome,
      data: timedOut,
    }
  }
  const late = await waitForClientToolCompletion({ ...wait, timeoutMs: LATE_ANSWER_READ_MS })
  return late ? answered(late, seconds) : null
}
