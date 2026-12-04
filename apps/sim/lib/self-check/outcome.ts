import { createLogger } from '@sim/logger'
import { getErrorMessage, getPostgresErrorCode } from '@sim/utils/errors'
import type { SelfCheckName, SelfCheckResult, SelfCheckStatus } from '@/lib/self-check/types'

const logger = createLogger('SelfCheck')

const SAFE_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/

/**
 * A short, non-sensitive identifier for a failure: the PostgreSQL or Node error code, else the
 * error's class name. Never the message, which can carry hosts, URLs, or credentials.
 */
export function errorCode(error: unknown): string {
  const code = getPostgresErrorCode(error)
  if (code && SAFE_CODE_PATTERN.test(code)) return code
  if (error instanceof Error && SAFE_CODE_PATTERN.test(error.name)) return error.name
  return 'unknown'
}

export interface CheckOutcome {
  status: SelfCheckStatus
  detail: string
}

/**
 * A failed check's outcome. The message goes to the app log only: the report is returned over
 * HTTP, so it names the error's code and points there.
 */
export function failedWith(check: SelfCheckName, error: unknown): CheckOutcome {
  logger.warn('Self-check failed', { check, error: getErrorMessage(error) })
  return { status: 'fail', detail: `error: ${errorCode(error)}; see app logs` }
}

/** Runs one check, timing it and turning a throw into a failure that names only its code. */
export async function timed(
  name: SelfCheckName,
  run: () => Promise<CheckOutcome>
): Promise<SelfCheckResult> {
  const startedAt = performance.now()
  let outcome: CheckOutcome
  try {
    outcome = await run()
  } catch (error) {
    outcome = failedWith(name, error)
  }
  return { name, ...outcome, durationMs: Math.round(performance.now() - startedAt) }
}

/**
 * Settles with `work`, or rejects with the signal's reason once it aborts (a `TimeoutError` for
 * `AbortSignal.timeout`). The work itself is left to settle on its own.
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}
