import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { permissionAccessRequest, user } from '@sim/db/schema'
import { permissionSatisfies, type PermissionType } from '@sim/platform-authz/workspace'
import { chunkArray } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, count, eq, gt, gte, inArray, isNotNull, isNull, lte, or, type SQL } from 'drizzle-orm'
import { loadAccessRequestMembership } from '@/lib/access-requests/application/authorization'
import type { AccessRequestActor } from '@/lib/access-requests/application/principal'
import {
  ACCESS_REQUEST_MAX_DAILY_SUBMISSIONS,
  ACCESS_REQUEST_MAX_PENDING,
  ACCESS_REQUEST_SUBMISSION_WINDOW_MS,
} from '@/lib/access-requests/constants'
import {
  PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
  PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
} from '@/lib/access-requests/notification-events'
import type { StoredAccessRequest } from '@/lib/access-requests/repository'
import {
  type AccessRequestDecision,
  storedAccessRequestTargetSchema,
} from '@/lib/access-requests/schemas'
import { isAccessRequestEnabled } from '@/lib/access-requests/settings'
import {
  type AccessRequestScope,
  WORKSPACE_BUDGET_TARGET_KEY,
  WORKSPACE_MEMBERSHIP_TARGET_KEY,
} from '@/lib/access-requests/targets'
import type { AccessRequestParty } from '@/lib/access-requests/types'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  enqueueOutboxEvent,
  enqueueOutboxEvents,
  MAX_BULK_ENQUEUE_EVENTS,
} from '@/lib/core/outbox/service'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { emitOrganizationWebhookEventTx } from '@/lib/organization-webhooks'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'

/**
 * Refuses filing while the organization has requests turned off, then serializes filing in the
 * organization. Takes the permission-group lock, a leaf: take every other advisory lock first.
 */
export async function beginAccessRequestFiling(
  executor: DbTransaction,
  organizationId: string
): Promise<void> {
  if (!(await isAccessRequestEnabled(organizationId, executor)))
    throw new ForbiddenOperationError(
      'ACCESS_REQUESTS_DISABLED',
      'Access requests are paused for this organization'
    )
  await acquirePermissionGroupOrgLock(executor, organizationId, {
    lockTimeoutAlreadyBounded: true,
  })
}

/** The scope a request is filed in, as its `scope_key` stores it. */
export function accessRequestScopeKey(scope: AccessRequestScope): string {
  return scope.kind === 'workspace'
    ? `workspace:${scope.workspaceId}`
    : `organization:${scope.organizationId}`
}

/**
 * The pending request for this target in this scope: the requester's, of which at most one
 * exists, or without `requesterId` the oldest from anyone.
 */
export async function findPendingAccessRequest(
  executor: DbOrTx,
  key: { organizationId: string; requesterId?: string; scopeKey: string; targetKey: string }
): Promise<StoredAccessRequest | undefined> {
  const [pending] = await executor
    .select()
    .from(permissionAccessRequest)
    .where(
      and(
        eq(permissionAccessRequest.organizationId, key.organizationId),
        key.requesterId ? eq(permissionAccessRequest.requesterId, key.requesterId) : undefined,
        eq(permissionAccessRequest.scopeKey, key.scopeKey),
        eq(permissionAccessRequest.targetKey, key.targetKey),
        eq(permissionAccessRequest.status, 'pending')
      )
    )
    .orderBy(permissionAccessRequest.createdAt)
    .limit(1)
  return pending
}

/**
 * The workspace's pending request for a higher credit budget, whoever filed it: a workspace has
 * at most one, which filing serializes under the organization's filing lock.
 */
function findPendingWorkspaceBudgetRequest(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string
): Promise<StoredAccessRequest | undefined> {
  return findPendingAccessRequest(executor, {
    organizationId,
    scopeKey: accessRequestScopeKey({ kind: 'workspace', workspaceId }),
    targetKey: WORKSPACE_BUDGET_TARGET_KEY,
  })
}

/**
 * Whether a workspace budget request's requester, whoever they are, is still the admin of its
 * workspace who filed it, so the request can still be approved and later filers share it.
 */
export async function isStillWorkspaceAdminWhoFiled(
  executor: DbOrTx,
  pending: Pick<StoredAccessRequest, 'requesterId' | 'organizationId' | 'membershipId'>,
  workspaceId: string
): Promise<boolean> {
  const membership = await loadAccessRequestMembership(
    executor,
    pending.requesterId,
    { kind: 'workspace', workspaceId },
    pending.organizationId
  )
  return membership?.membershipId === pending.membershipId && membership.role === 'admin'
}

/**
 * The workspace's pending budget request while it can still be approved; one whose requester is
 * no longer the admin who filed it is not pending in effect, since the next filing replaces it.
 */
export async function findLivePendingWorkspaceBudgetRequest(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string
): Promise<StoredAccessRequest | undefined> {
  const pending = await findPendingWorkspaceBudgetRequest(executor, organizationId, workspaceId)
  return pending && (await isStillWorkspaceAdminWhoFiled(executor, pending, workspaceId))
    ? pending
    : undefined
}

export function isAccessRequestExpired(
  row: Pick<StoredAccessRequest, 'expiresAt'>,
  now: Date = new Date()
): boolean {
  return row.expiresAt !== null && row.expiresAt <= now
}

export interface AccessRequestOutcome {
  status: Exclude<StoredAccessRequest['status'], 'pending'>
  decisionReason?: string
  /** What fulfilling the request applied. */
  decision?: AccessRequestDecision
  /** Who decided; omitted when the request ends on its own, as by expiry or a removal. */
  decider?: AccessRequestActor
}

/** The columns naming who decided a request, with their name as it is now. */
async function accessRequestDecisionColumns(
  executor: DbTransaction,
  decider: AccessRequestActor | undefined
) {
  if (!decider) return {}
  if (decider.kind === 'organization_api_key')
    return {
      decidedByKind: decider.kind,
      decidedByApiKeyId: decider.keyId,
      decidedByName: decider.keyName,
    }
  const [person] = await executor
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, decider.userId))
    .limit(1)
  return {
    decidedByKind: decider.kind,
    decidedBy: decider.userId,
    decidedByName: person ? person.name || person.email : null,
  }
}

/** The credit limit a fulfilled credit request set, as the `access_request.resolved` event names it. */
function appliedCreditLimit(decision: AccessRequestDecision | undefined): number | null {
  if (decision?.resolutionKind === 'usage_limit') return decision.newLimitCredits
  return decision?.workspaceBudget?.appliedLimitCredits ?? null
}

/**
 * How a fulfilled permission request was applied, as the `access_request.resolved` event names it.
 * A permission approval stored before grants existed changed the group.
 */
function appliedOutcome(decision: AccessRequestDecision | undefined) {
  if (decision?.resolutionKind !== 'permission') return null
  return decision.outcome ?? 'policy'
}

/** The decider as the `access_request.resolved` event names them. */
function webhookResolvedBy(decider: AccessRequestActor | undefined) {
  if (!decider) return null
  return decider.kind === 'user'
    ? { kind: decider.kind, id: decider.userId }
    : { kind: decider.kind, id: decider.keyId }
}

/**
 * Records a decision on the requests `where` selects and announces each one. Every way a request
 * ends goes through here, so none is decided without its DECIDED notification and its
 * `access_request.resolved` organization webhook event.
 */
async function decideAccessRequestsTx(
  executor: DbTransaction,
  where: SQL,
  outcome: AccessRequestOutcome,
  now: Date = new Date()
): Promise<string[]> {
  const { decider, ...decision } = outcome
  /**
   * Original columns only, and decider columns only when someone decided: removals run this
   * against whatever columns the schema has so far.
   */
  const decided = await executor
    .update(permissionAccessRequest)
    .set({
      ...decision,
      ...(await accessRequestDecisionColumns(executor, decider)),
      decidedAt: now,
      updatedAt: now,
    })
    .where(where)
    .returning({
      id: permissionAccessRequest.id,
      organizationId: permissionAccessRequest.organizationId,
      requesterId: permissionAccessRequest.requesterId,
      workspaceId: permissionAccessRequest.workspaceId,
      status: permissionAccessRequest.status,
    })
  const ids = decided.map(({ id }) => id)
  for (const batch of chunkArray(ids, MAX_BULK_ENQUEUE_EVENTS))
    await enqueueOutboxEvents(
      executor,
      PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
      batch.map((requestId) => ({ requestId }))
    )
  for (const row of decided)
    await emitOrganizationWebhookEventTx(executor, {
      organizationId: row.organizationId,
      type: 'access_request.resolved',
      data: {
        accessRequest: {
          id: row.id,
          requesterId: row.requesterId,
          workspaceId: row.workspaceId,
          status: decision.status,
          resolvedBy: webhookResolvedBy(decider),
          appliedPermission: decision.decision?.membership?.appliedPermission ?? null,
          appliedCreditLimit: appliedCreditLimit(decision.decision),
          outcome: appliedOutcome(decision.decision),
          accessGrantId: decision.decision?.grant?.id ?? null,
          resolvedAt: now.toISOString(),
        },
      },
    })
  return ids
}

/**
 * Decides one request if it is still pending, and reads it back. Undefined when the expiry sweep
 * or another caller ended it since it was read: a request is never decided, announced or audited
 * twice. For a caller that read the request without locking it.
 */
export async function decidePendingAccessRequest(
  executor: DbTransaction,
  requestId: string,
  outcome: AccessRequestOutcome,
  now: Date = new Date()
): Promise<StoredAccessRequest | undefined> {
  const byId = eq(permissionAccessRequest.id, requestId)
  const [decidedId] = await decideAccessRequestsTx(
    executor,
    and(byId, eq(permissionAccessRequest.status, 'pending')) as SQL,
    outcome,
    now
  )
  if (!decidedId) return undefined
  const [row] = await executor.select().from(permissionAccessRequest).where(byId).limit(1)
  return row
}

/**
 * {@link decidePendingAccessRequest} for a request the caller holds locked and saw pending, so it
 * is decided; one that is no longer pending is returned as it was left.
 */
export async function decideAccessRequest(
  executor: DbTransaction,
  requestId: string,
  outcome: AccessRequestOutcome,
  now: Date = new Date()
): Promise<StoredAccessRequest> {
  const decided = await decidePendingAccessRequest(executor, requestId, outcome, now)
  if (decided) return decided
  const [row] = await executor
    .select()
    .from(permissionAccessRequest)
    .where(eq(permissionAccessRequest.id, requestId))
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Access request not found')
  return row
}

/**
 * Cancels the pending requests a removal leaves nothing to decide about: those for an archived
 * workspace or one that left the organization, or a person's once they leave the organization.
 * Runs in the removal's transaction.
 */
export async function cancelPendingAccessRequestsTx(
  executor: DbTransaction,
  scope: {
    organizationId?: string
    workspaceIds?: readonly string[]
    requesterId?: string
    reason: string
  }
): Promise<number> {
  const conditions: SQL[] = [eq(permissionAccessRequest.status, 'pending')]
  if (scope.organizationId)
    conditions.push(eq(permissionAccessRequest.organizationId, scope.organizationId))
  if (scope.workspaceIds)
    conditions.push(inArray(permissionAccessRequest.workspaceId, [...scope.workspaceIds]))
  if (scope.requesterId) conditions.push(eq(permissionAccessRequest.requesterId, scope.requesterId))
  const where = conditions.length > 1 ? and(...conditions) : undefined
  if (!where) throw new Error('Cancelling access requests needs a scope')
  const cancelled = await decideAccessRequestsTx(executor, where, {
    status: 'cancelled',
    decisionReason: scope.reason,
  })
  return cancelled.length
}

/**
 * Closes the person's pending request to join the workspace once they hold `permission` there,
 * when that is what it asked for or more: whoever gave them the access answered it. Runs in the
 * transaction that gave it, which holds the workspace's invitation key, as resolving a membership
 * request does, so the two cannot lock the request and the member rows in opposite orders.
 */
export async function closeSatisfiedMembershipRequestTx(
  executor: DbTransaction,
  access: {
    organizationId: string
    workspaceId: string
    userId: string
    permission: PermissionType
    /** Who gave the access, recorded as the request's decider. */
    grantedBy: AccessRequestActor
  }
): Promise<void> {
  const pending = await findPendingAccessRequest(executor, {
    organizationId: access.organizationId,
    requesterId: access.userId,
    scopeKey: accessRequestScopeKey({ kind: 'workspace', workspaceId: access.workspaceId }),
    targetKey: WORKSPACE_MEMBERSHIP_TARGET_KEY,
  })
  const target = pending && storedAccessRequestTargetSchema.safeParse(pending.target).data
  const stillPending =
    pending &&
    and(eq(permissionAccessRequest.id, pending.id), eq(permissionAccessRequest.status, 'pending'))
  if (
    !stillPending ||
    target?.kind !== 'workspace_membership' ||
    !permissionSatisfies(access.permission, target.permission)
  )
    return
  await decideAccessRequestsTx(executor, stillPending, {
    status: 'closed',
    decisionReason: 'This access, or more, was granted another way.',
    decider: access.grantedBy,
  })
}

/** Pending requests that have not reached their expiry, the only ones still awaiting review. */
function unexpiredAccessRequests(now: Date = new Date()): SQL | undefined {
  return or(isNull(permissionAccessRequest.expiresAt), gt(permissionAccessRequest.expiresAt, now))
}

/**
 * Closes pending requests past their expiry, oldest first, skipping any a reviewer holds. Returns
 * how many it closed; fewer than `limit` means none are left.
 */
export async function closeExpiredAccessRequestsTx(
  executor: DbTransaction,
  reason: string,
  limit: number,
  now: Date = new Date()
): Promise<number> {
  const expired = await executor
    .select({
      id: permissionAccessRequest.id,
      organizationId: permissionAccessRequest.organizationId,
      workspaceId: permissionAccessRequest.workspaceId,
      requesterId: permissionAccessRequest.requesterId,
      target: permissionAccessRequest.target,
    })
    .from(permissionAccessRequest)
    .where(
      and(
        eq(permissionAccessRequest.status, 'pending'),
        isNotNull(permissionAccessRequest.expiresAt),
        lte(permissionAccessRequest.expiresAt, now)
      )
    )
    .orderBy(permissionAccessRequest.expiresAt)
    .limit(limit)
    .for('update', { skipLocked: true })
  if (expired.length === 0) return 0
  const closed = await decideAccessRequestsTx(
    executor,
    inArray(
      permissionAccessRequest.id,
      expired.map(({ id }) => id)
    ),
    { status: 'closed', decisionReason: reason },
    now
  )
  for (const row of expired)
    await recordAuditOnce(
      `access-request-expired:${row.id}`,
      {
        workspaceId: row.workspaceId,
        actorId: null,
        actorName: 'System',
        action: AuditAction.PERMISSION_ACCESS_REQUEST_CLOSED,
        resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
        resourceId: row.id,
        description: reason,
        metadata: {
          organizationId: row.organizationId,
          requesterId: row.requesterId,
          target: row.target,
        },
        detached: true,
      },
      executor
    )
  return closed.length
}

export type NewAccessRequest = Omit<typeof permissionAccessRequest.$inferInsert, 'id'>

/** The columns naming who filed a request for its requester; all null when they filed it. */
export function accessRequestFilingColumns(filer: AccessRequestParty | null) {
  return {
    filedByKind: filer?.kind ?? null,
    filedByUserId: filer?.kind === 'user' ? filer.id : null,
    filedByApiKeyId: filer?.kind === 'organization_api_key' ? filer.id : null,
    filedByName: filer?.name ?? null,
  }
}

/** The filer as the `access_request.created` event names them; null when the requester filed. */
function webhookFiler(row: StoredAccessRequest) {
  const id = row.filedByKind === 'user' ? row.filedByUserId : row.filedByApiKeyId
  return row.filedByKind && id ? { kind: row.filedByKind, id } : null
}

/**
 * Inserts a request within the requester's caps and notifies the organization's reviewers, who
 * were already told of an entry it `joins`. `filedFor` words a refusal for whoever the request is
 * for: the caller, or someone else.
 */
export async function insertAccessRequest(
  executor: DbTransaction,
  values: NewAccessRequest,
  filedFor: 'self' | 'other',
  joins = false
): Promise<StoredAccessRequest> {
  const subject = filedFor === 'self' ? 'You have' : 'The member has'
  const requesterRequests = and(
    eq(permissionAccessRequest.organizationId, values.organizationId),
    eq(permissionAccessRequest.requesterId, values.requesterId)
  )
  const [outstanding] = await executor
    .select({ total: count() })
    .from(permissionAccessRequest)
    .where(
      and(
        requesterRequests,
        eq(permissionAccessRequest.status, 'pending'),
        unexpiredAccessRequests()
      )
    )
  if ((outstanding?.total ?? 0) >= ACCESS_REQUEST_MAX_PENDING)
    throw new OrchestrationError(
      'conflict',
      `${subject} ${ACCESS_REQUEST_MAX_PENDING} pending requests. Cancel an existing request before sending another.`
    )
  const [daily] = await executor
    .select({ total: count() })
    .from(permissionAccessRequest)
    .where(
      and(
        requesterRequests,
        gte(
          permissionAccessRequest.createdAt,
          new Date(Date.now() - ACCESS_REQUEST_SUBMISSION_WINDOW_MS)
        )
      )
    )
  if ((daily?.total ?? 0) >= ACCESS_REQUEST_MAX_DAILY_SUBMISSIONS)
    throw new OrchestrationError(
      'conflict',
      `${subject} sent ${ACCESS_REQUEST_MAX_DAILY_SUBMISSIONS} requests in the last 24 hours. Try again later.`
    )
  const [row] = await executor
    .insert(permissionAccessRequest)
    .values({ id: generateId(), ...values })
    .returning()
  if (!joins)
    await enqueueOutboxEvent(executor, PERMISSION_ACCESS_REQUEST_CREATED_EVENT, {
      requestId: row.id,
    })
  await emitOrganizationWebhookEventTx(executor, {
    organizationId: row.organizationId,
    type: 'access_request.created',
    data: {
      accessRequest: {
        id: row.id,
        requesterId: row.requesterId,
        workspaceId: row.workspaceId,
        requestedFor: row.requestedFor,
        target: storedAccessRequestTargetSchema.parse(row.target),
        status: 'pending',
        filedBy: webhookFiler(row),
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt?.toISOString() ?? null,
      },
    },
  })
  return row
}
