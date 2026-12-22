import { findCause } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import type { ProviderKeySource } from '@/lib/api-key/byok'
import { isHosted } from '@/lib/core/config/env-flags'
import { markFailureKind } from '@/lib/core/errors/failure-log'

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

/**
 * Attributes a provider's rejection of the key to its owner: a workspace or caller key is the
 * author's, and so is any key on a self-hosted deployment (its operator's). Sim's own key on hosted
 * Sim, or a key of unknown origin, stays internal so it pages.
 */
export function attributeProviderKeyRejection(
  error: unknown,
  source: ProviderKeySource | undefined
): void {
  if (!isProviderKeyRejection(error)) return
  const authorsKey = !isHosted || source === 'workspace' || source === 'caller'
  markFailureKind(error, authorsKey ? 'user' : 'internal')
}
