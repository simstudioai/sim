import { findCause } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'

function hasKeyRejectionStatus(value: unknown): boolean {
  const status = isRecordLike(value) ? value.status : undefined
  return status === 401 || status === 402 || status === 403
}

/**
 * A provider's 401, 402 or 403, on the thrown value itself (which need not be an `Error`) or
 * anywhere in its cause chain, where adapters keep the SDK error.
 */
export function isProviderKeyRejection(error: unknown): boolean {
  if (hasKeyRejectionStatus(error)) return true
  return findCause(error, (link): link is Error => hasKeyRejectionStatus(link)) !== undefined
}
