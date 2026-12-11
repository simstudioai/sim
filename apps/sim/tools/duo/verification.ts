import { toStringOrNull } from '@sim/utils/coerce'

function requireResult(data: Record<string, unknown>, what: string): string {
  if (typeof data.result !== 'string' || !data.result) {
    throw new Error(`Duo returned an unexpected ${what} without a result`)
  }
  return data.result
}

/**
 * Reads the outcome of an Auth API authentication.
 *
 * `verified` needs both an `allow` result and an `allow` status. Duo also answers `allow` with the
 * status `bypass` for someone it never asked, so the result alone proves nothing, and a status Duo
 * has not documented is treated as not verified.
 */
export function readAuthOutcome(data: Record<string, unknown>) {
  const result = requireResult(data, 'authentication answer')
  const status = toStringOrNull(data.status)
  return {
    verified: result === 'allow' && status === 'allow',
    result,
    status,
    statusMessage: toStringOrNull(data.status_msg),
  }
}

/** Reads the outcome of one Admin API verification push. Only `approve` is a confirmation. */
export function readPushOutcome(data: Record<string, unknown>, pushId: string) {
  const result = requireResult(data, 'verification push answer')
  if (data.push_id !== pushId) {
    throw new Error('Duo returned an unexpected answer about a different verification push')
  }
  return { verified: result === 'approve', result, pushId }
}
