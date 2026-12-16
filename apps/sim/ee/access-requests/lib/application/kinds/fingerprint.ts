import { createHash } from 'node:crypto'

/**
 * The fingerprint a preview hands the reviewer and an apply must present: a hash of everything
 * the kind's approval depends on, so an apply against a request that has since moved is refused.
 */
export function fingerprintOf(inputs: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
}
