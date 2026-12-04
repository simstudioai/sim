import { getPostgresErrorCode } from '@sim/utils/errors'
import type { SelfCheckName, SelfCheckResult, SelfCheckStatus } from '@/lib/self-check/types'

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
    outcome = { status: 'fail', detail: `error: ${errorCode(error)}` }
  }
  return { name, ...outcome, durationMs: Math.round(performance.now() - startedAt) }
}

/** Rejects with a `TimeoutError` once `ms` pass; the work itself is left to settle on its own. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Timed out')
      error.name = 'TimeoutError'
      reject(error)
    }, ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}
