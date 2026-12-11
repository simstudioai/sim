import type { MeetingConflict } from '@/lib/api/contracts/meetings'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** The recorder may not go on, for a reason it acts on. */
export class MeetingConflictError extends OrchestrationError {
  constructor(
    readonly reason: MeetingConflict['reason'],
    message: string,
    /** The recording in the way, for `recording_elsewhere`. */
    readonly activeMeeting?: { id: string; title: string; startedAt: Date; onThisDevice: boolean }
  ) {
    super('conflict', message)
    this.name = 'MeetingConflictError'
  }
}

/** The meeting takes no more lines, so the recorder must discard what it holds for it. */
export class MeetingGoneError extends OrchestrationError {
  constructor() {
    super('not_found', 'This meeting was deleted or its transcript has expired')
    this.name = 'MeetingGoneError'
  }
}

export class MeetingNotFoundError extends OrchestrationError {
  constructor() {
    super('not_found', 'Meeting not found')
    this.name = 'MeetingNotFoundError'
  }
}
