import { OrchestrationError } from '@/lib/core/orchestration/types'

/** The organization's admin has not registered Glean, or not said when it shuts off. */
export function notSetUp(): OrchestrationError {
  return new OrchestrationError('conflict', 'Importing from Glean is not set up')
}

export function paused(): OrchestrationError {
  return new OrchestrationError('conflict', 'An admin has paused importing from Glean')
}

export function shutOff(): OrchestrationError {
  return new OrchestrationError('conflict', 'Glean has shut off, so nothing more can be imported')
}
