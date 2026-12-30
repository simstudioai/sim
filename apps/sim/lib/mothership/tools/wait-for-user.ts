import { isRecordLike } from '@sim/utils/object'
import { LRUCache } from 'lru-cache'
import { requestJson } from '@/lib/api/client/request'
import { copilotConfirmContract } from '@/lib/api/contracts/copilot'

/** What the chat reports for a waiting call: the Done button, or a message the user sent. */
export type WaitForUserAnswer = { answer: 'done' } | { answer: 'message'; message: string }

/** How a wait ended, as the agent reads it from the call's result and the chat recaps it. */
export type WaitForUserOutcome =
  | { outcome: 'done'; instruction: string }
  | { outcome: 'message'; userMessage: string }
  | { outcome: 'timeout'; instruction: string }

/** The reason the agent gave, shown above the Done button. */
export function waitForUserReason(args: unknown): string {
  return isRecordLike(args) && typeof args.reason === 'string' ? args.reason.trim() : ''
}

/** How a settled wait ended, read back from its result; null for anything else. */
export function readWaitForUserOutcome(output: unknown): WaitForUserOutcome | null {
  if (!isRecordLike(output)) return null
  if (output.outcome === 'message' && typeof output.userMessage === 'string') {
    return { outcome: 'message', userMessage: output.userMessage }
  }
  if (
    (output.outcome === 'done' || output.outcome === 'timeout') &&
    typeof output.instruction === 'string'
  ) {
    return { outcome: output.outcome, instruction: output.instruction }
  }
  return null
}

const answeredWaits = new LRUCache<string, true>({ max: 200 })
const answeredWaitListeners = new Set<() => void>()

function setWaitAnswered(toolCallId: string, answered: boolean): void {
  if (answered) answeredWaits.set(toolCallId, true)
  else answeredWaits.delete(toolCallId)
  for (const listener of answeredWaitListeners) listener()
}

/**
 * Subscribes to {@link isWaitForUserAnswered} changes, for `useSyncExternalStore`: every Done
 * button for one wait (the chat's and the resource panel's) disables as soon as either is pressed.
 */
export function subscribeWaitForUserAnswers(listener: () => void): () => void {
  answeredWaitListeners.add(listener)
  return () => {
    answeredWaitListeners.delete(listener)
  }
}

/**
 * Whether this tab already answered the wait. The call stays executing on screen until the
 * server's result arrives, so a message sent in that gap must not be taken as another answer.
 */
export function isWaitForUserAnswered(toolCallId: string): boolean {
  return answeredWaits.has(toolCallId)
}

/** One quick retry, each attempt short: a message that cannot answer the wait is sent normally. */
const ANSWER_ATTEMPTS = 2
const ANSWER_ATTEMPT_TIMEOUT_MS = 5_000

/**
 * Answers a waiting call for the user, from the Done button or a chat message. True only when
 * this answer certainly settled the wait. False when the wait was already settled (a Done
 * elsewhere, an earlier reply, its timeout) or when a retry cannot tell whether the lost first
 * attempt landed: a message is then sent normally, since a repeat beats a lost message. Throws
 * when the answer could not be delivered at all.
 */
export async function answerWaitForUser(
  toolCallId: string,
  answer: WaitForUserAnswer
): Promise<boolean> {
  setWaitAnswered(toolCallId, true)
  const body = { toolCallId, status: 'success' as const, message: answer.answer, data: answer }
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await requestJson(copilotConfirmContract, {
        body,
        signal: AbortSignal.timeout(ANSWER_ATTEMPT_TIMEOUT_MS),
      })
      return attempt === 1 && response.alreadySettled !== true
    } catch (error) {
      if (attempt >= ANSWER_ATTEMPTS) {
        setWaitAnswered(toolCallId, false)
        throw error
      }
    }
  }
}
