export const SELF_CHECK_NAMES = [
  'database',
  'migrations',
  'redis',
  'realtime',
  'mothership',
  'microsoft',
  'sandbox.execution',
  'sandbox.identity',
  'sandbox.metadata',
  'sandbox.kubeApi',
  'sandbox.lateral',
  'sandbox.neighbor',
] as const

export const SELF_CHECK_STATUSES = ['pass', 'fail', 'warn', 'skip'] as const

export type SelfCheckName = (typeof SELF_CHECK_NAMES)[number]
export type SelfCheckStatus = (typeof SELF_CHECK_STATUSES)[number]

/**
 * One check's outcome. `detail` is a fixed phrase plus, on failure, an error code or name: never
 * an error message, host, URL, or credential, because the report is returned over HTTP.
 */
export interface SelfCheckResult {
  name: SelfCheckName
  status: SelfCheckStatus
  durationMs: number
  detail: string
}

export interface SelfCheckReport {
  /** False when any check failed; a warning or a skip leaves it true. */
  ok: boolean
  checks: SelfCheckResult[]
}
