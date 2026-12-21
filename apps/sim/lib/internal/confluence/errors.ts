export class ConfluenceOperationError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: Record<string, unknown>,
    /** How long a rate-limited response asked the caller to wait. */
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'ConfluenceOperationError'
  }
}
