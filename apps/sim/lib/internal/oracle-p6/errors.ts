/**
 * A failure whose message is safe to show the caller. `status` is the HTTP
 * status the tool operation answers with: 4xx for a refusal P6 or Sim already
 * decided on (never retried), 5xx for an outage.
 */
export class OracleP6Error extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'OracleP6Error'
    this.status = status
  }
}
