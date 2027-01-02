import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * Admission found this send's claim taken by another attempt with the same
 * `userMessageId`: this attempt held its in-progress claim past the 60s TTL
 * before admitting (branch, attachment and context preparation can run that
 * long), and a retry re-claimed it. That attempt may admit the turn, so the
 * client must treat this like a duplicate, not a refusal.
 */
export class ChatSendSupersededError extends OrchestrationError {
  constructor() {
    super('conflict', 'This send was superseded; retry the message')
    this.name = 'ChatSendSupersededError'
  }
}

/**
 * The turn's id names a steer a run of this chat already applied: the message is in that run's
 * turn, so the client treats this as sent, like the worker's own `input_applied` refusal.
 */
export class SteerAlreadyAppliedError extends OrchestrationError {
  constructor() {
    super('conflict', 'This message was already included in the response it steered')
    this.name = 'SteerAlreadyAppliedError'
  }
}
