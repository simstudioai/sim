import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { truncateAtCodePoint } from '@sim/utils/string'
import {
  ASYNC_TOOL_CONFIRMATION_STATUS,
  type AsyncTerminalCompletionSnapshot,
} from '@/lib/mothership/async-runs/lifecycle'
import { getAsyncToolCall } from '@/lib/mothership/async-runs/repository'
import { MAX_CHAT_MESSAGE_LENGTH } from '@/lib/mothership/chat/context-limits'
import { publishChatStatusChanged } from '@/lib/mothership/chat-status'
import { STORED_RESULT_READ_MS } from '@/lib/mothership/constants'
import { WAIT_FOR_USER_SECONDS } from '@/lib/mothership/generated/protocol'
import { waitForClientToolCompletion } from '@/lib/mothership/request/tools/client'
import { sealClientToolSettlement } from '@/lib/mothership/request/tools/client-completion-seal.server'
import { settleClientToolCall } from '@/lib/mothership/request/tools/client-settlement.server'
import type { WaitForUserAnswer, WaitForUserOutcome } from '@/lib/mothership/tools/wait-for-user'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('WaitForUser')

/** What settles a wait: the chat's Done or message, or this side's timeout after `seconds`. */
type WaitSettlement = WaitForUserAnswer | { answer: 'timeout'; seconds: number }

/** "N minutes" for whole minutes, "N seconds" otherwise, so the agent reads how long it was. */
function waitDuration(seconds: number): string {
  if (seconds < 60 || seconds % 60 !== 0) return `${seconds} second${seconds === 1 ? '' : 's'}`
  const minutes = seconds / 60
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}

/**
 * Reads what settled the call; anything else counts as Done. Only typed fields are kept, and a
 * message no longer than a chat message may be, since it reaches the agent as one.
 */
function parseSettlement(data: unknown): WaitSettlement {
  if (!isRecordLike(data)) return { answer: 'done' }
  if (data.answer === 'message' && typeof data.message === 'string') {
    return {
      answer: 'message',
      message: truncateAtCodePoint(data.message, MAX_CHAT_MESSAGE_LENGTH, ''),
    }
  }
  // A timeout a pre-release Sim stored as its finished outcome, read back after a takeover.
  if (data.outcome === 'timeout') return { answer: 'timeout', seconds: WAIT_FOR_USER_SECONDS }
  if (data.answer === 'timeout' && typeof data.seconds === 'number') {
    const seconds = Math.round(data.seconds)
    return { answer: 'timeout', seconds: Math.min(WAIT_FOR_USER_SECONDS, Math.max(1, seconds)) }
  }
  return { answer: 'done' }
}

/** The agent-facing result, written here so no client can supply the agent's instructions. */
function outcomeOf(settlement: WaitSettlement): WaitForUserOutcome {
  switch (settlement.answer) {
    case 'message':
      return { outcome: 'message', userMessage: settlement.message }
    case 'timeout':
      return {
        outcome: 'timeout',
        instruction: `The user did not respond within ${waitDuration(settlement.seconds)}. Don't wait for this blocker again in this turn. Finish any work that doesn't need it, then end your turn saying exactly what is blocked and that the user can finish it and reply to continue.`,
      }
    case 'done':
      return {
        outcome: 'done',
        instruction:
          "The user says they finished. Take a fresh snapshot to confirm the blocker is gone before continuing; don't assume it worked.",
      }
  }
}

/** A failure or cancel passes through; a success becomes the agent-facing result. */
function answered(completion: AsyncTerminalCompletionSnapshot): AsyncTerminalCompletionSnapshot {
  if (completion.status !== ASYNC_TOOL_CONFIRMATION_STATUS.success) return completion
  const outcome = outcomeOf(parseSettlement(completion.data))
  return { status: completion.status, message: outcome.outcome, data: outcome }
}

/** The chat the wait belongs to, so the user's other windows and chats hear it is waiting. */
interface WaitingChat {
  chatId: string
  userId: string
  workspaceId?: string
  organizationId?: string
}

/** Carries the call id, so a takeover that re-hands the same wait is not announced twice. */
function announceWaiting(
  { chatId, userId, workspaceId, organizationId }: WaitingChat,
  toolCallId: string
): void {
  try {
    publishChatStatusChanged(
      organizationId ? { organizationId, userId } : { workspaceId, userId },
      { chatId, type: 'waiting', toolCallId }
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
  runId: string
  userId: string
  /** The most the call's deadline leaves for the wait. */
  timeoutMs: number
  abortSignal?: AbortSignal
  registry?: ResolvedSecretTraceRegistry
}

/**
 * Holds a `wait_for_user` call until the chat answers it (Done or a message) or it runs out. A
 * timeout settles the call here, durably, so a Done pressed afterwards finds it settled; an
 * answer that wins that race is read instead. The run is parked meanwhile, so the wait costs no
 * model tokens. Null when the wait was aborted.
 */
export async function waitForUserAnswer({
  chat,
  timeoutMs,
  ...wait
}: WaitForUserAnswerOptions): Promise<AsyncTerminalCompletionSnapshot | null> {
  const { toolCallId, runId, userId } = wait
  if (chat) announceWaiting(chat, toolCallId)
  const startedAt = Date.now()
  const completion = await waitForClientToolCompletion({
    ...wait,
    timeoutMs: Math.min(timeoutMs, WAIT_FOR_USER_SECONDS * 1000),
  })
  if (completion) return answered(completion)
  if (wait.abortSignal?.aborted) return null

  // The call's deadline can end the wait early (a takeover re-hands it late): say how long it was.
  const seconds = Math.min(
    WAIT_FOR_USER_SECONDS,
    Math.max(1, Math.round((Date.now() - startedAt) / 1000))
  )
  // Stored and read back the way the chat's own answer is, so it is projected and persisted for a
  // takeover or restart that re-reads the call.
  await settleClientToolCall({
    toolCallId,
    status: ASYNC_TOOL_CONFIRMATION_STATUS.success,
    message: 'timeout',
    data: await sealClientToolSettlement((await getAsyncToolCall(toolCallId))?.result, {
      toolCallId,
      runId,
      userId,
      message: 'timeout',
      data: { answer: 'timeout', seconds } satisfies WaitSettlement,
    }),
    guard: { kind: 'open' },
  })
  const settled = await waitForClientToolCompletion({ ...wait, timeoutMs: STORED_RESULT_READ_MS })
  return settled ? answered(settled) : null
}
