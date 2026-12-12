import type { SummaryFailure } from '@/lib/meetings/summary/store'

/** A summary that could not be written, with the reason kept on the meeting. */
export class SummaryError extends Error {
  constructor(
    readonly reason: SummaryFailure,
    message: string
  ) {
    super(message)
    this.name = 'SummaryError'
  }
}
