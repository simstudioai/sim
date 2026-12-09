import type { Logger } from '@sim/logger'

/** Each kind of website trouble is logged at most this often; visitors meanwhile get the same answer. */
const FAILURE_LOG_INTERVAL_MS = 60_000

/** A warning logged at most once a minute, however many requests meet the same trouble. */
export function throttledWarning(
  logger: Logger,
  message: string
): (details: Record<string, string>) => void {
  let lastLoggedAt = Number.NEGATIVE_INFINITY
  return (details) => {
    const now = Date.now()
    if (now - lastLoggedAt < FAILURE_LOG_INTERVAL_MS) return
    lastLoggedAt = now
    logger.warn(message, details)
  }
}
