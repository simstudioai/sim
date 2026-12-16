const MINUTE_MS = 60_000

/** A person who has to sign in again is tried again this often, so reconnecting is enough. */
export const SIGN_IN_RECHECK_MS = 6 * 60 * MINUTE_MS

/** When the next scheduled run is due: one interval from now. */
export function nextRunAfter(now: Date, intervalMinutes: number): Date {
  return new Date(now.getTime() + intervalMinutes * MINUTE_MS)
}
