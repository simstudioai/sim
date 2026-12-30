import { createHash } from 'node:crypto'
import { permissionAccessRequest } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { type AccessRequestActor, actingUserId } from '@/lib/access-requests/application/principal'
import type { StoredAccessRequest } from '@/lib/access-requests/repository'
import {
  type AccessRequestDecision,
  storedAccessRequestDecisionSchema,
} from '@/lib/access-requests/schemas'
import type { StoredAccessRequestTarget } from '@/lib/access-requests/targets'
import type { AccessRequestPreview } from '@/lib/access-requests/types'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { lockOrganizationMemberRows } from '@/lib/organizations/members/locks'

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
      ? { outcome: preview.outcome, appliesIn: preview.appliesIn, grant: preview.grant }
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
export function lockApproverAndRequester(
  tx: DbTransaction,
  row: StoredAccessRequest,
  _target: StoredAccessRequestTarget,
  actor: AccessRequestActor
): Promise<undefined> {
  return lockApproverAnd(tx, row.organizationId, [row.requesterId], actor)
}

/**
 * {@link lockApproverAndRequester} for a request others may share: everyone in its workspace with
 * an open request for the item, a superset of those the decision covers.
 */
export async function lockApproverAndRequesters(
  tx: DbTransaction,
  row: StoredAccessRequest,
  _target: StoredAccessRequestTarget,
  actor: AccessRequestActor
): Promise<undefined> {
  const joined = row.workspaceId
    ? await tx
        .select({ requesterId: permissionAccessRequest.requesterId })
        .from(permissionAccessRequest)
        .where(
          and(
            eq(permissionAccessRequest.organizationId, row.organizationId),
            eq(permissionAccessRequest.status, 'pending'),
            eq(permissionAccessRequest.workspaceId, row.workspaceId),
            eq(permissionAccessRequest.targetKey, row.targetKey)
          )
        )
    : []
  return lockApproverAnd(
    tx,
    row.organizationId,
    [...new Set([row.requesterId, ...joined.map(({ requesterId }) => requesterId)])],
    actor
  )
}

async function lockApproverAnd(
  tx: DbTransaction,
  organizationId: string,
  requesterIds: readonly string[],
  actor: AccessRequestActor
): Promise<undefined> {
  await acquireOrganizationMutationLock(tx, organizationId)
  const approverId = actingUserId(actor)
  await lockOrganizationMemberRows(
    tx,
    organizationId,
    approverId ? [approverId, ...requesterIds] : requesterIds
  )
  return undefined
}
