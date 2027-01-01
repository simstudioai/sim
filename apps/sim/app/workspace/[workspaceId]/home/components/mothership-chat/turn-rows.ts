import { startsTurn } from '@/lib/mothership/chat/turn-start'
import type { ChatMessage } from '@/app/workspace/[workspaceId]/home/types'

interface TurnRows {
  /**
   * Stable per-row identity for virtualizer measurement caching and React reconciliation. User
   * rows key on their message id; assistant rows key on their turn position
   * (`assistant:<turn>:<ordinal>`), so a streaming placeholder keeps the same element, and its
   * smooth-text state, when the persisted message arrives with a new id or a steer joins its turn.
   */
  keys: string[]
  /** For each row, the user message that started the turn before it, never a steer. */
  questions: Array<ChatMessage | undefined>
}

/** Row keys and each row's question for the chat list, with steers kept inside their turn. */
export function turnRows(messages: ChatMessage[]): TurnRows {
  const keys: string[] = []
  const questions: Array<ChatMessage | undefined> = []
  let question: ChatMessage | undefined
  let ordinal = 0
  for (const [index, message] of messages.entries()) {
    questions[index] = question
    if (message.role === 'user') {
      keys[index] = message.id
      if (startsTurn(message)) {
        question = message
        ordinal = 0
      }
    } else {
      keys[index] = question ? `assistant:${question.id}:${ordinal++}` : message.id
    }
  }
  return { keys, questions }
}
