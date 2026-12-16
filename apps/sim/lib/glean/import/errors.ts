import { OrchestrationError } from '@/lib/core/orchestration/types'

/** The organization's admin has not registered Glean. */
export function notSetUp(): OrchestrationError {
  return new OrchestrationError('conflict', 'Importing from Glean is not set up')
}

/** An admin has not turned the import on, or has turned it off. */
export function turnedOff(): OrchestrationError {
  return new OrchestrationError('conflict', 'An admin has importing from Glean turned off')
}
