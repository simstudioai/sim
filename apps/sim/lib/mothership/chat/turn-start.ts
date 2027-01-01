interface TranscriptMessage {
  role: string
  id: string
  streamId?: string | null
}

/**
 * The turn a message belongs to: its stream, or its own id when it was saved before streams were.
 * A steer a run applied is stored as a user message under that run's stream (`storeAppliedSteer`),
 * so it belongs to the turn it steered rather than starting one.
 */
export function turnOf(message: TranscriptMessage): string {
  return message.streamId ?? message.id
}

/** Whether a message is the user message that starts its turn, not a steer applied to one. */
export function startsTurn(message: TranscriptMessage): boolean {
  return message.role === 'user' && turnOf(message) === message.id
}
