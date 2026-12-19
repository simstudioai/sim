import { isRecordLike } from '@sim/utils/object'
import { LRUCache } from 'lru-cache'
import { reportClientToolCompletion } from '@/lib/mothership/tools/client/completion'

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
 * Answers a waiting call for the user, from the Done button or a chat message. False when the
 * wait was already settled (a Done elsewhere, an earlier reply, or its timeout), so this answer
 * was not taken. After a failed attempt a settled call may be this answer's own first delivery,
 * so it counts as taken: a message is never delivered twice. Throws, leaving the wait open, when
 * the answer could not be delivered.
 */
export async function answerWaitForUser(
  toolCallId: string,
  answer: WaitForUserAnswer
): Promise<boolean> {
  answeredWaits.set(toolCallId, true)
  for (let attempt = 1; ; attempt++) {
    try {
      const { alreadySettled } = await reportClientToolCompletion(
        toolCallId,
        'success',
        answer.answer,
        answer,
        undefined,
        AbortSignal.timeout(ANSWER_ATTEMPT_TIMEOUT_MS),
        1
      )
      return attempt > 1 || !alreadySettled
    } catch (error) {
      if (attempt >= ANSWER_ATTEMPTS) {
        answeredWaits.delete(toolCallId)
        throw error
      }
    }
  }
}
