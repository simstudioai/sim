const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** The last daily run starts this long before Glean shuts off, with time left to finish. */
const LAST_RUN_LEAD_MS = 4 * HOUR_MS

/** How long after the shutoff date a person's report is kept. */
const REPORT_KEPT_MS = 90 * DAY_MS

/** A person who has to sign in again is tried again this often, so reconnecting is enough. */
export const SIGN_IN_RECHECK_MS = 6 * HOUR_MS

/** When the next daily run is due: a day from now, or the last one before Glean shuts off. */
export function nextDailyRun(now: Date, shutoffAt: Date, waitMs = DAY_MS): Date | null {
  const last = shutoffAt.getTime() - LAST_RUN_LEAD_MS
  if (now.getTime() >= last) return null
  return new Date(Math.min(now.getTime() + waitMs, last))
}

/** When the last daily run is due, or now where that time has passed. */
export function lastDailyRun(now: Date, shutoffAt: Date): Date {
  return new Date(Math.max(now.getTime(), shutoffAt.getTime() - LAST_RUN_LEAD_MS))
}

export function reportKeptUntil(shutoffAt: Date): Date {
  return new Date(shutoffAt.getTime() + REPORT_KEPT_MS)
}

/** Reports of a shutoff on or before this are over. */
export function reportCutoff(now: Date): Date {
  return new Date(now.getTime() - REPORT_KEPT_MS)
}
