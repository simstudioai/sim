import { findCause } from '@sim/utils/errors'

/**
 * The provider could not start a sandbox in time: a quota is spent, the API server is throttling,
 * or the sandbox could not be scheduled, pulled, or reached before its deadline. Its message says
 * which, so callers report it as is rather than as a crash; a later attempt may succeed.
 */
export class SandboxCapacityError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SandboxCapacityError'
  }
}

/** The {@link SandboxCapacityError} that `error` is or was caused by, if any. */
export function findSandboxCapacityError(error: unknown): SandboxCapacityError | undefined {
  return findCause(
    error,
    (cause): cause is SandboxCapacityError => cause instanceof SandboxCapacityError
  )
}
