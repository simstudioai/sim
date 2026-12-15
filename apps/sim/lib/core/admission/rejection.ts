/**
 * Codes for admission refusals that hold until a person changes billing, account or
 * workspace state, carried on the preprocessing error next to
 * `WORKFLOW_NOT_DEPLOYED_CODE`. Resending the same delivery cannot succeed, so
 * an unattended sender that retries on a non-2xx only loops.
 *
 * Reservation headroom denials are deliberately absent: they clear as in-flight
 * runs settle, so a retry can succeed. So is a usage ledger that could not be
 * read, which fails closed without saying anything about the payer. A reservation
 * with not one base charge left under the limit is `USAGE_LIMIT_EXCEEDED`.
 */
export const ADMISSION_REJECTION_CODE = {
  USAGE_LIMIT_EXCEEDED: 'USAGE_LIMIT_EXCEEDED',
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  /** Holds until the member rejoins, or an organization admin transfers or deletes the workspace. */
  WORKSPACE_RETIRED: 'WORKSPACE_RETIRED',
} as const

const DETERMINISTIC_ADMISSION_REJECTION_CODES: ReadonlySet<string> = new Set(
  Object.values(ADMISSION_REJECTION_CODE)
)

/** The failure's code when it is a deterministic admission rejection, else `undefined`. */
export function getDeterministicAdmissionRejectionCode(failure: {
  code?: string
}): string | undefined {
  return failure.code && DETERMINISTIC_ADMISSION_REJECTION_CODES.has(failure.code)
    ? failure.code
    : undefined
}
