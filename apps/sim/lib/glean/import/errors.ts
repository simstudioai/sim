import { OrchestrationError } from '@/lib/core/orchestration/types'

/** The organization does not let the person keep files in Sim, so theirs wait until it does. */
export class GleanFilesOffError extends Error {
  constructor() {
    super('Files are turned off for this person')
    this.name = 'GleanFilesOffError'
  }
}

/** The organization's admin has not registered Glean. */
export function notSetUp(): OrchestrationError {
  return new OrchestrationError('conflict', 'Importing from Glean is not set up')
}

/** An admin has not turned the import on, or has turned it off. */
export function turnedOff(): OrchestrationError {
  return new OrchestrationError('conflict', 'An admin has importing from Glean turned off')
}
