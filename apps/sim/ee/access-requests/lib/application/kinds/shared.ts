import { createHash } from 'node:crypto'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { lockOrganizationMemberRows } from '@/lib/organizations/members/locks'
import {
  type AccessRequestActor,
  actingUserId,
} from '@/ee/access-requests/lib/application/principal'
import type { StoredAccessRequest } from '@/ee/access-requests/lib/repository'
import {
  type AccessRequestDecision,
  storedAccessRequestDecisionSchema,
} from '@/ee/access-requests/lib/schemas'
import type { StoredAccessRequestTarget } from '@/ee/access-requests/lib/targets'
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
    ...(preview.resolutionKind === 'permission'
      ? { outcome: preview.outcome, grant: preview.grant }
      : {}),
    ...applied,
  })
}

/**
 * The organization mutation lock, then the approver's and requester's organization `member` rows,
 * before an apply reads the workspace: every writer of workspace access takes member rows ahead
 * of the workspace row (the role editor among them), so taking the workspace first deadlocks
 * against a role change for either of them.
 */
export async function lockApproverAndRequester(
  tx: DbTransaction,
  row: StoredAccessRequest,
  _target: StoredAccessRequestTarget,
  actor: AccessRequestActor
): Promise<undefined> {
  await acquireOrganizationMutationLock(tx, row.organizationId)
  const approverId = actingUserId(actor)
  await lockOrganizationMemberRows(
    tx,
    row.organizationId,
    approverId ? [approverId, row.requesterId] : [row.requesterId]
  )
  return undefined
}
