const MINUTE_MS = 60_000

/** A person who has to sign in again is tried again this often, so reconnecting is enough. */
export const SIGN_IN_RECHECK_MINUTES = 6 * 60

/** When the next scheduled run is due: this long from now. */
export function nextRunAfter(now: Date, minutes: number): Date {
  return new Date(now.getTime() + minutes * MINUTE_MS)
}
