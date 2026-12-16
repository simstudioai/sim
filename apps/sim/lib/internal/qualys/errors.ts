/**
 * A Qualys call that failed in a way the caller should see: the provider's status (or 429 for a
 * rate or concurrency limit, with how long to wait) and a message safe to show in a run log.
 */
export class QualysOperationError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message)
    this.name = 'QualysOperationError'
  }
}
