/** A shared operating budget is exhausted; callers must not retry outside this admission gate. */
export class OutboundAdmissionError extends Error {
  readonly retryable = false
  constructor(
    readonly retryAfterMs: number,
    readonly status: 429 | 503 = 429
  ) {
    super(
      status === 429
        ? 'The connection is busy. Try again shortly.'
        : 'Connection request admission is temporarily unavailable.'
    )
    this.name = 'OutboundAdmissionError'
  }
}
