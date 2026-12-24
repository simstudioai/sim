export class ConfluenceOperationError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: Record<string, unknown>,
    /** How long a rate-limited response asked the caller to wait. */
    readonly retryAfterMs?: number,
    /** Which limit a rate-limited response said it went over, from `RateLimit-Reason`. */
    readonly rateLimitReason?: string
  ) {
    super(message)
    this.name = 'ConfluenceOperationError'
  }
}
