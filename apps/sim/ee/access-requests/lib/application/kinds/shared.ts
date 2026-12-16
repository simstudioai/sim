import { createHash } from 'node:crypto'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  type AccessRequestDecision,
  storedAccessRequestDecisionSchema,
} from '@/ee/access-requests/lib/schemas'
import type { AccessRequestPreview } from '@/ee/access-requests/lib/types'

/**
 * The fingerprint a preview hands the reviewer and an apply must present: a hash of everything
 * the kind's approval depends on, so an apply against a request that has since moved is refused.
 */
export function fingerprintOf(inputs: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
}

/** A whole number of credits above `current`; otherwise `refusal` is the validation error. */
export function readRaisedCreditLimit(
  value: number | undefined,
  current: number,
  refusal: string
): number {
  if (value === undefined || !Number.isSafeInteger(value) || value <= current)
    throw new OrchestrationError('validation', refusal)
  return value
}

/** The decision a fulfilled request stores: what was reviewed, plus what the apply set. */
export function decisionFromPreview(
  preview: AccessRequestPreview,
  applied: Partial<AccessRequestDecision> = {}
): AccessRequestDecision {
  return storedAccessRequestDecisionSchema.parse({
    resolutionKind: preview.resolutionKind,
    changes: preview.changes,
    impact: preview.impact,
    group: preview.group,
    currentLimitCredits: preview.currentLimitCredits,
    newLimitCredits: null,
    fingerprint: preview.fingerprint,
    ...applied,
  })
}
