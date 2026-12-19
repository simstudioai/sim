import { isRecordLike } from '@sim/utils/object'
import {
  WAIT_FOR_USER_DEFAULT_SECONDS,
  WaitForUserInputSchema,
} from '@/lib/mothership/generated/protocol'
import { reportClientToolCompletion } from '@/lib/mothership/tools/client/completion'

/** What the chat reports for a waiting call: the Done button, or a message the user sent. */
export type WaitForUserAnswer = { answer: 'done' } | { answer: 'message'; message: string }

/** How a wait ended, as the agent reads it from the call's result and the chat recaps it. */
export type WaitForUserOutcome =
  | { outcome: 'done'; instruction: string }
  | { outcome: 'message'; userMessage: string }
  | { outcome: 'timeout'; instruction: string }

/** How long the call waits for the user, in seconds; arguments the worker would refuse keep the default. */
export function waitForUserSeconds(args: unknown): number {
  // Only the field: the call's arguments also carry the worker's activity label.
  const timeout = isRecordLike(args) ? args.timeoutSeconds : undefined
  return (
    WaitForUserInputSchema.shape.timeoutSeconds.safeParse(timeout).data ??
    WAIT_FOR_USER_DEFAULT_SECONDS
  )
}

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

/** Answers a waiting call for the user, from the Done button or a chat message. */
export function answerWaitForUser(toolCallId: string, answer: WaitForUserAnswer): Promise<void> {
  return reportClientToolCompletion(toolCallId, 'success', answer.answer, answer)
}
