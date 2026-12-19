import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import {
  ASYNC_TOOL_CONFIRMATION_STATUS,
  type AsyncTerminalCompletionSnapshot,
} from '@/lib/mothership/async-runs/lifecycle'
import { getAsyncToolCall } from '@/lib/mothership/async-runs/repository'
import { publishChatStatusChanged } from '@/lib/mothership/chat-status'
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

const logger = createLogger('WaitForUser')

/** Long enough to read back the stored result once the wait ran out. */
const SETTLED_READ_MS = 5_000

/** "N minutes" for whole minutes, "N seconds" otherwise, so the agent reads how long it was. */
function waitDuration(seconds: number): string {
  if (seconds < 60 || seconds % 60 !== 0) return `${seconds} second${seconds === 1 ? '' : 's'}`
  const minutes = seconds / 60
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}

/** The agent-facing result for an answer, or for a wait that ran out after `seconds`. */
function waitForUserOutcome(
  answer: WaitForUserAnswer | 'timeout',
  seconds: number
): WaitForUserOutcome {
  if (answer === 'timeout') {
    return {
      outcome: 'timeout',
      instruction: `The user did not respond within ${waitDuration(seconds)}. Don't wait for this blocker again in this turn. Finish any work that doesn't need it, then end your turn saying exactly what is blocked and that the user can finish it and reply to continue.`,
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

/** The chat the wait belongs to, so the user's other windows and chats hear it is waiting. */
interface WaitingChat {
  chatId: string
  userId: string
  workspaceId?: string
  organizationId?: string
}

function announceWaiting({ chatId, userId, workspaceId, organizationId }: WaitingChat): void {
  try {
    publishChatStatusChanged(
      organizationId ? { organizationId, userId } : { workspaceId, userId },
      { chatId, type: 'waiting' }
    )
  } catch (error) {
    logger.warn('Could not announce the wait for the user', {
      chatId,
      error: getErrorMessage(error),
    })
  }
}

interface WaitForUserAnswerOptions {
  /** Announced to the user's chat event streams when the wait starts. */
  chat?: WaitingChat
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
  chat,
  args,
  timeoutMs,
  ...wait
}: WaitForUserAnswerOptions): Promise<AsyncTerminalCompletionSnapshot | null> {
  const seconds = waitForUserSeconds(args)
  if (chat) announceWaiting(chat)
  const startedAt = Date.now()
  const completion = await waitForClientToolCompletion({
    ...wait,
    timeoutMs: Math.min(timeoutMs, seconds * 1000),
  })
  if (completion) return answered(completion, seconds)
  if (wait.abortSignal?.aborted) return null

  // The call's deadline can end the wait early (a takeover re-hands it late): say how long it was.
  const waited = Math.min(seconds, Math.max(1, Math.round((Date.now() - startedAt) / 1000)))
  const timedOut = waitForUserOutcome('timeout', waited)
  const { toolCallId, runId, userId } = wait
  const settle = (data: unknown) =>
    settleClientToolCall({
      toolCallId,
      status: ASYNC_TOOL_CONFIRMATION_STATUS.success,
      message: timedOut.outcome,
      data,
      guard: { kind: 'open' },
    })
  if (!runId) {
    await settle(timedOut)
    return {
      status: ASYNC_TOOL_CONFIRMATION_STATUS.success,
      message: timedOut.outcome,
      data: timedOut,
    }
  }
  // Stored and read back the way the chat's own answer is, so it is projected and persisted for a
  // takeover or restart that re-reads the call; an answer that won the race is read instead.
  await settle(
    await sealClientToolSettlement((await getAsyncToolCall(toolCallId))?.result, {
      toolCallId,
      runId,
      userId,
      message: timedOut.outcome,
      data: timedOut,
    })
  )
  const settled = await waitForClientToolCompletion({ ...wait, timeoutMs: SETTLED_READ_MS })
  return settled ? answered(settled, seconds) : null
}
