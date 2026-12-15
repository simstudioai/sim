/**
 * Organization Membership Management
 *
 * Shared helpers for adding and removing users from organizations.
 * Used by both regular routes and admin routes to ensure consistent business logic.
 */

import { db } from '@sim/db'
import {
  account,
  credential,
  invitation,
  member,
  organization,
  permissionGroupMember,
  permissions,
  subscriptionSponsorship,
  subscription as subscriptionTable,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { normalizeEmail } from '@sim/utils/string'
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm'
import { revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
import { invalidateMembershipCache } from '@/lib/auth/security-policy'
import { applySessionPolicyToNewMember } from '@/lib/auth/session-policy'
import { createUserStatsIfMissing, syncUsageLimitsFromSubscription } from '@/lib/billing/core/usage'
import { assertNoUnresolvedEnterpriseIssuance } from '@/lib/billing/enterprise-outbox'
import {
  acquireOrganizationMutationLock,
  acquireUserBillingIdentityLock,
} from '@/lib/billing/organizations/identity-lock'
import { setOrgMemberUsageLimit } from '@/lib/billing/organizations/member-limits'
import { MEMBER_BILLING_RECONCILIATION_EVENT_TYPE } from '@/lib/billing/organizations/membership-reconciliation-event'
import { reassignOrganizationSharedResourcesTx } from '@/lib/billing/organizations/resource-handoff'
import { resolveOrganizationSeatPolicyTx } from '@/lib/billing/organizations/seat-policy'
import { isPaid, sqlIsPro } from '@/lib/billing/plan-helpers'
import { changeOrganizationWorkspaceBilledAccountsInTx } from '@/lib/billing/storage/payer-transfer'
import { ENTITLED_SUBSCRIPTION_STATUSES } from '@/lib/billing/subscriptions/utils'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import { resolveSeatCap } from '@/lib/billing/validation/seat-management'
import { OUTBOX_EVENT_TYPES } from '@/lib/billing/webhooks/outbox-events'
import {
  enqueueCancelAtPeriodEndSync,
  isCancelAtPeriodEndSettled,
} from '@/lib/billing/webhooks/subscription-sync'
import { type ForbiddenDetailCode, ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import { OrchestrationError, type OrchestrationErrorCode } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { revokeWorkspaceCredentialMembershipsTx } from '@/lib/credentials/access'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import { isRetryableTransactionError } from '@/lib/db/transaction'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import { removeMemberMeetings } from '@/lib/meetings/membership'
import { type StoppedRun, stopLiveRunsTx } from '@/lib/mothership/async-runs/repository'
import { enqueueMemoryCleanup } from '@/lib/mothership/memories/cleanup-outbox'
import type { PersonalOrganizationAuditActor } from '@/lib/organizations/lifecycle-audit'
import { requireMemberManagementAuthority } from '@/lib/organizations/members/authority'
import {
  revokePersonalApiKeysTx,
  revokeUserSessionsTx,
} from '@/lib/organizations/members/revocation'
import {
  ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE,
  getOrganizationMemberRole,
  getUserOrganization,
  getUserTeamMembership,
} from '@/lib/organizations/membership-read'
import {
  acquirePersonalOrganizationWorkspaceLocksTx,
  assertPersonalOrganizationWorkspacesLockedTx,
  createPersonalOrganizationTx,
  type RetirePersonalOrganizationResult,
  retirePersonalOrganizationTx,
} from '@/lib/organizations/personal'
import { reassignOrganizationProjects } from '@/lib/projects/membership'
import {
  handoffProjectsForOrganizationDepartureTx,
  lockProjectsForResourceDepartureTx,
} from '@/lib/projects/resource-handoff'
import { removeWorkspaceSkillMembershipsTx } from '@/lib/skills/access'
import { MEMBER_WORKSPACE_ENSURE_EVENT } from '@/lib/workspaces/member-workspaces/events'
import { notAnotherMembersWorkspace } from '@/lib/workspaces/member-workspaces/scope'
import { reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx } from '@/lib/workspaces/resource-handoff'
import { hasRetiredMemberWorkspace } from '@/lib/workspaces/retirement/state'
import { WorkspaceBillingAccountRemovalError } from '@/lib/workspaces/utils'
import { endDirectoryMembershipTx } from '@/ee/scim/lib/identity/end-directory-membership'
import { assertSelfLeaveNotScimManaged } from '@/ee/scim/lib/managed-membership'

const logger = createLogger('OrganizationMembership')

const ORG_MEMBERSHIP_LOCK_TIMEOUT_MS = 5_000

/**
 * Serialize concurrent membership changes for a `(user, org)` pair via a
 * transaction-scoped Postgres advisory lock. Callers acquire it at the top of
 * the transaction that both decides and mutates membership — removal does
 * check-then-delete; acceptance re-checks the member then grants — so an invite
 * acceptance can't interleave with a removal and leave the user with workspace
 * access but no org membership (or vice versa).
 *
 * `pg_advisory_xact_lock` auto-releases at transaction end, so there's no
 * session lock to leak onto a pooled connection, and the `lock_timeout` bounds
 * the wait (it raises SQLSTATE 55P03 instead of hanging) if a holder is stuck.
 */
export async function acquireOrgMembershipLock(
  tx: DbTransaction,
  userId: string,
  organizationId: string
): Promise<void> {
  await tx.execute(
    sql`select set_config('lock_timeout', ${`${ORG_MEMBERSHIP_LOCK_TIMEOUT_MS}ms`}, true)`
  )
  await acquireAdvisoryXactLock(tx, 'organization_membership', `${userId}:${organizationId}`)
}

/**
 * Acquires the canonical organization → user-billing-identity → membership
 * lock sequence for a mutation whose validity depends on a user's standing in
 * one or more organizations.
 *
 * Keeping this order in one helper lets organization access removal and
 * credential creation share the same serialization fence. If credential
 * creation wins, a later transfer sees the new source-owned credential and
 * blocks. If transfer wins, credential creation re-reads access after the
 * transfer and refuses the insert.
 */
export async function acquireOrganizationUserMutationLocks(
  tx: DbTransaction,
  params: { userId: string; organizationIds: string[] }
): Promise<void> {
  const organizationIds = [...new Set(params.organizationIds)].sort()
  for (const organizationId of organizationIds) {
    await acquireOrganizationMutationLock(tx, organizationId)
  }
  await acquireUserBillingIdentityLock(tx, params.userId)
  for (const organizationId of organizationIds) {
    await acquireOrgMembershipLock(tx, params.userId, organizationId)
  }
}

/**
 * The locks a user joining an organization takes, in the order every join takes them: their
 * personal organization's workspaces first (the join may retire it, which row-locks them), then
 * {@link acquireOrganizationUserMutationLocks} for the organization they join. A personal
 * workspace created between the two refuses the join rather than being locked out of order.
 */
export async function acquireOrganizationJoinLocksTx(
  tx: DbTransaction,
  userId: string,
  organizationId: string
): Promise<void> {
  const personalWorkspaceIds = await acquirePersonalOrganizationWorkspaceLocksTx(tx, userId)
  await acquireOrganizationUserMutationLocks(tx, { userId, organizationIds: [organizationId] })
  await assertPersonalOrganizationWorkspacesLockedTx(tx, userId, personalWorkspaceIds)
}

export type BillingBlockReason = 'payment_failed' | 'dispute'

/**
 * Get all member user IDs for an organization
 */
async function getOrgMemberIds(organizationId: string): Promise<string[]> {
  const members = await db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, organizationId))

  return members.map((m) => m.userId)
}

/**
 * Block all members of an organization for billing reasons
 * Returns the number of members actually blocked
 *
 * Reason priority: dispute > payment_failed
 * A payment_failed block won't overwrite an existing dispute block
 */
export async function blockOrgMembers(
  organizationId: string,
  reason: BillingBlockReason
): Promise<number> {
  const memberIds = await getOrgMemberIds(organizationId)

  if (memberIds.length === 0) {
    return 0
  }

  // Don't overwrite dispute blocks with payment_failed (dispute is higher priority)
  const whereClause =
    reason === 'payment_failed'
      ? and(
          inArray(userStats.userId, memberIds),
          or(ne(userStats.billingBlockedReason, 'dispute'), isNull(userStats.billingBlockedReason))
        )
      : inArray(userStats.userId, memberIds)

  const result = await db
    .update(userStats)
    .set({ billingBlocked: true, billingBlockedReason: reason })
    .where(whereClause)
    .returning({ userId: userStats.userId })

  return result.length
}

/**
 * Unblock all members of an organization blocked for a specific reason
 * Only unblocks members blocked for the specified reason (not other reasons)
 * Returns the number of members actually unblocked
 */
export async function unblockOrgMembers(
  organizationId: string,
  reason: BillingBlockReason
): Promise<number> {
  const memberIds = await getOrgMemberIds(organizationId)

  if (memberIds.length === 0) {
    return 0
  }

  const result = await db
    .update(userStats)
    .set({ billingBlocked: false, billingBlockedReason: null })
    .where(and(inArray(userStats.userId, memberIds), eq(userStats.billingBlockedReason, reason)))
    .returning({ userId: userStats.userId })

  return result.length
}

export interface RestoreProResult {
  restored: boolean
  usageRestored: boolean
  subscriptionId?: string
}

/**
 * Restore a user's personal Pro subscription if it was paused
 * (`cancelAtPeriodEnd = true`). No usage moves — ledger entity stamps kept
 * their personal usage attributed to them throughout the org membership.
 *
 * Errors propagate to the caller so webhook handlers can rely on Stripe
 * retry semantics.
 *
 * Idempotent: early returns when the user has no paused Pro subscription,
 * so re-runs after a successful restore are no-ops.
 *
 * Called when:
 *   - A member leaves a team (via `removeUserFromOrganization`).
 *   - A team subscription ends (members stay but get Pro restored).
 */
export async function restoreUserProSubscription(userId: string): Promise<RestoreProResult> {
  const result: RestoreProResult = {
    restored: false,
    usageRestored: false,
  }

  await db.transaction(async (tx) => {
    await acquireUserBillingIdentityLock(tx, userId)
    // The personal subscription row is the cross-organization serialization
    // point shared with paid-org joins. Lock and re-read it before deciding to
    // restore so a concurrent join cannot commit membership while this path
    // leaves the user's personal Pro unpaused.
    const [personalPro] = await tx
      .select()
      .from(subscriptionTable)
      .where(
        and(
          eq(subscriptionTable.referenceId, userId),
          inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES),
          sqlIsPro(subscriptionTable.plan)
        )
      )
      .for('update')
      .limit(1)

    if (!personalPro?.stripeSubscriptionId) return
    if (
      await isCancelAtPeriodEndSettled(
        tx,
        personalPro.id,
        Boolean(personalPro.cancelAtPeriodEnd),
        false
      )
    ) {
      return
    }
    result.subscriptionId = personalPro.id

    const teamMembership = await getUserTeamMembership(userId, tx)
    if (teamMembership) {
      const paidOrganizationSubscriptions = await tx
        .select({ plan: subscriptionTable.plan })
        .from(subscriptionTable)
        .where(
          and(
            eq(subscriptionTable.referenceId, teamMembership.organizationId),
            inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES)
          )
        )
      if (paidOrganizationSubscriptions.some((orgSubscription) => isPaid(orgSubscription.plan))) {
        return
      }
    }

    await tx
      .update(subscriptionTable)
      .set({ cancelAtPeriodEnd: false })
      .where(eq(subscriptionTable.id, personalPro.id))

    await enqueueCancelAtPeriodEndSync(tx, {
      stripeSubscriptionId: personalPro.stripeSubscriptionId,
      subscriptionId: personalPro.id,
      cancelAtPeriodEnd: false,
      reason: 'member-left-paid-org',
    })

    result.restored = true
  })

  if (result.restored) {
    logger.info('Restored personal Pro subscription (DB committed, Stripe queued)', {
      userId,
      subscriptionId: result.subscriptionId,
      usageRestored: result.usageRestored,
    })
  }

  return result
}

export interface PauseProForOrgCoverageResult {
  /**
   * True when an entitled paid organization covers this user — regardless of
   * whether this call changed any state (the personal Pro may already be
   * pausing). Callers gate coverage-dependent behavior on this, never on
   * `paused`, so repeated invocations stay consistent.
   */
  covered: boolean
  /** True only when this call transitioned the personal Pro to cancel at period end. */
  paused: boolean
  subscriptionId?: string
  organizationId?: string
}

/**
 * Pause (cancel at period end) a user's entitled personal Pro subscription
 * because an organization with an entitled paid subscription already covers
 * them. Transactional fence behind the checkout admission guard: it closes
 * the race where a user starts a personal checkout while uncovered, joins a
 * paid org mid-checkout, and completes payment after the join.
 *
 * The user keeps the period they paid for and the subscription simply does
 * not renew — the same state a paid-org joiner's personal Pro enters, so the
 * billing UI already renders it. If they leave the org before period end,
 * `restoreUserProSubscription` un-pauses it automatically.
 *
 * Unlike `applyPaidOrgJoinBillingTx` (the join-time pause), this does NOT
 * snapshot or zero current-period usage: by the time this runs the user's
 * usage already attributes to the organization pool, and moving it into the
 * pro snapshot would undercount the org's period.
 *
 * Idempotent: no state change when there is no entitled personal Pro, when
 * it is already pausing, or when no entitled paid org covers the user. All
 * checks re-run under the user billing identity lock and a `FOR UPDATE` read
 * of the personal subscription row — the same serialization points as the
 * join and restore paths.
 */
export async function pauseProSubscriptionForOrgCoverage(
  userId: string
): Promise<PauseProForOrgCoverageResult> {
  const result: PauseProForOrgCoverageResult = { covered: false, paused: false }

  await db.transaction(async (tx) => {
    await acquireUserBillingIdentityLock(tx, userId)

    /**
     * Coverage is determined before (and independent of) the personal-sub
     * lookup: `covered` reports the organization's coverage truth even when
     * no entitled personal Pro row exists, exactly as the result contract
     * promises. Callers gate free→paid transition handling on it, so a
     * personal-sub lookup miss must not read as "not covered".
     */
    const teamMembership = await getUserTeamMembership(userId, tx)
    if (!teamMembership) return

    const organizationSubscriptions = await tx
      .select({ plan: subscriptionTable.plan, referenceId: subscriptionTable.referenceId })
      .from(subscriptionTable)
      .where(
        and(
          eq(subscriptionTable.referenceId, teamMembership.organizationId),
          inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES)
        )
      )
    const coveringSubscription = organizationSubscriptions.find((organizationSubscription) =>
      isPaid(organizationSubscription.plan)
    )
    if (!coveringSubscription) return

    result.covered = true
    result.organizationId = coveringSubscription.referenceId

    const [personalPro] = await tx
      .select()
      .from(subscriptionTable)
      .where(
        and(
          eq(subscriptionTable.referenceId, userId),
          inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES),
          sqlIsPro(subscriptionTable.plan)
        )
      )
      .for('update')
      .limit(1)

    if (!personalPro) return

    result.subscriptionId = personalPro.id

    if (
      await isCancelAtPeriodEndSettled(
        tx,
        personalPro.id,
        Boolean(personalPro.cancelAtPeriodEnd),
        true
      )
    ) {
      return
    }

    await tx
      .update(subscriptionTable)
      .set({ cancelAtPeriodEnd: true })
      .where(eq(subscriptionTable.id, personalPro.id))

    if (personalPro.stripeSubscriptionId) {
      await enqueueCancelAtPeriodEndSync(tx, {
        stripeSubscriptionId: personalPro.stripeSubscriptionId,
        subscriptionId: personalPro.id,
        cancelAtPeriodEnd: true,
        reason: 'covered-by-organization',
      })
    }

    result.paused = true
  })

  if (result.paused) {
    logger.warn(
      'Paused personal Pro created while covered by an organization subscription (kept until period end, Stripe sync queued)',
      {
        userId,
        subscriptionId: result.subscriptionId,
        organizationId: result.organizationId,
      }
    )
  }

  return result
}

export interface AddMemberParams {
  userId: string
  organizationId: string
  role: 'admin' | 'member' | 'owner'
  /** Who is adding them, recorded when the join retires their personal organization. */
  actor: PersonalOrganizationAuditActor
  /** Skip Pro snapshot/cancellation logic (default: false) */
  skipBillingLogic?: boolean
  /** Skip seat validation (default: false) */
  skipSeatValidation?: boolean
  /** Restrict billing decisions to an already-resolved entitled organization subscription. */
  organizationSubscriptionId?: string
}

interface AddMemberResult {
  success: boolean
  memberId?: string
  error?: string
  failureCode?: MembershipAdditionFailureCode
  billingActions: {
    proUsageSnapshotted: boolean
    /**
     * True when this function marked the user's personal Pro for
     * cancellation at period end AND enqueued the Stripe sync via
     * the outbox. Callers should NOT make a Stripe call themselves.
     */
    proCancelledAtPeriodEnd: boolean
  }
}

export interface EnsureMemberResult extends AddMemberResult {
  alreadyMember: boolean
  existingOrgId?: string
  /** The personal organization this join retired, when it retired one. */
  retirement?: RetirePersonalOrganizationResult
}

export interface RemoveMemberParams {
  userId: string
  organizationId: string
  memberId: string
  /** Who is removing them, recorded on the personal organization they leave into. */
  actor: PersonalOrganizationAuditActor
  /** Skip departed usage capture and Pro restoration (default: false) */
  skipBillingLogic?: boolean
  /**
   * Also delete the member's personal API keys. Off by default: personal keys
   * are the person's own and outlive one organization. Directory
   * deprovisioning turns it on, because there the person is leaving Sim as far
   * as the organization is concerned.
   */
  revokePersonalApiKeys?: boolean
  /** The caller's own session token, kept alive when a member removes themselves. */
  spareSessionToken?: string
  /** Verified session row to preserve during a self-removal. */
  spareSessionId?: string
  /** Acting member whose management authority is rechecked under the mutation lock. */
  actorUserId?: string
  /** Legacy compound callers consume failure results; application use cases propagate errors. */
  onError?: 'return-failure' | 'throw'
  /**
   * Only remove the member when they hold no remaining permission on any of the
   * org's workspaces, evaluated atomically under the membership lock. Used by
   * the workspace-removal path so a concurrent invite acceptance can't be raced
   * into a "workspace access but no membership" state. When access remains, the
   * member is kept and the result has `removed: false`.
   */
  requireNoOrgWorkspaceAccess?: boolean
}

export interface RemoveMemberResult {
  success: boolean
  error?: string
  /** How a failure classifies, so callers never read `error` to decide a status. */
  errorCode?: OrchestrationErrorCode
  /** Set when policy refused the removal, as opposed to it failing. */
  refusalCode?: ForbiddenDetailCode
  /**
   * Whether the member row was actually deleted. `false` (with `success: true`)
   * when `requireNoOrgWorkspaceAccess` was set and the user still had workspace
   * access, so the membership was intentionally left in place.
   */
  removed?: boolean
  billingActions: {
    usageCaptured: number
    proRestored: boolean
    usageRestored: boolean
    workspaceAccessRevoked: number
    pendingInvitationsCancelled: number
  }
  /**
   * Chat runs the change stopped in its transaction. The caller delivers their Stop with
   * `deliverRunStops`: this module sits in page graphs that must not load that delivery.
   */
  stoppedRuns: StoppedRun[]
}

export interface RemoveExternalWorkspaceAccessResult {
  success: boolean
  error?: string
  /** How a failure classifies, so callers never read `error` to decide a status. */
  errorCode?: OrchestrationErrorCode
  workspaceAccessRevoked: number
  permissionGroupsRevoked: number
  credentialMembershipsRevoked: number
  pendingInvitationsCancelled: number
  /**
   * Chat runs the change stopped in its transaction. The caller delivers their Stop with
   * `deliverRunStops`: this module sits in page graphs that must not load that delivery.
   */
  stoppedRuns: StoppedRun[]
}

type MembershipAdditionFailureCode =
  | 'user-not-found'
  | 'organization-not-found'
  | 'personal-organization'
  | 'already-in-other-organization'
  | 'no-seats-available'

async function reassignOwnedOrganizationResourcesTx({
  tx,
  userId,
  organizationId,
  workspaceIds,
}: {
  tx: DbTransaction
  userId: string
  organizationId: string
  workspaceIds: string[]
}) {
  /** Project gates precede the workspace owner rewrite, the order file writers lock in. */
  if (workspaceIds.length > 0) await lockProjectsForResourceDepartureTx(tx, workspaceIds)
  const ownerId = await reassignOrganizationSharedResourcesTx(tx, organizationId, userId)
  if (!ownerId) return { retiredWorkspaceIds: [] as string[] }

  await reassignOrganizationProjects(tx, {
    organizationId,
    fromUserId: userId,
    toUserId: ownerId,
    workspaceIds,
  })
  await handoffProjectsForOrganizationDepartureTx(tx, organizationId, userId)

  if (workspaceIds.length === 0) return { retiredWorkspaceIds: [] as string[] }

  /**
   * A departed member's member workspace is retired, not handed over: it runs nothing, stays
   * read-only, and is restored if they rejoin (see `workspace.retiredAt`). It keeps naming them.
   */
  await tx
    .update(workspace)
    .set({ retiredAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNull(workspace.retiredAt),
        inArray(workspace.id, workspaceIds)
      )
    )
  /**
   * Every retired workspace of theirs, including one still retired from an earlier departure
   * whose restore had not run yet when they left again: none of them is handed over.
   */
  const retired = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNotNull(workspace.retiredAt),
        inArray(workspace.id, workspaceIds)
      )
    )
  const retiredWorkspaceIds = retired.map((row) => row.id)

  /** The owner becomes the lifecycle anchor of every workspace, retired ones included. */
  const reassignedWorkspaces = await tx
    .update(workspace)
    .set({ ownerId, updatedAt: new Date() })
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.ownerId, userId),
        inArray(workspace.id, workspaceIds)
      )
    )
    .returning({
      id: workspace.id,
      memberUserId: workspace.memberUserId,
    })

  if (reassignedWorkspaces.length === 0) {
    return { retiredWorkspaceIds }
  }

  /** Member workspaces get no grant: the owner's role already makes them an admin there. */
  const grantedWorkspaces = reassignedWorkspaces.filter((row) => row.memberUserId === null)
  const now = new Date()
  if (grantedWorkspaces.length === 0) return { retiredWorkspaceIds }
  await tx
    .insert(permissions)
    .values(
      grantedWorkspaces.map((row) => ({
        id: generateId(),
        userId: ownerId,
        entityType: 'workspace',
        entityId: row.id,
        permissionType: 'admin' as const,
        createdAt: now,
        updatedAt: now,
      }))
    )
    .onConflictDoUpdate({
      target: [permissions.userId, permissions.entityType, permissions.entityId],
      set: { permissionType: 'admin', updatedAt: now },
    })

  return { retiredWorkspaceIds }
}

/**
 * Transaction-enlisted invitation acceptance path. Membership, personal-Pro
 * handling, invitation status, and workspace permissions all commit or roll
 * back together in the caller's transaction.
 */
export async function ensureUserInOrganizationTx(
  tx: DbTransaction,
  params: AddMemberParams
): Promise<EnsureMemberResult> {
  const {
    userId,
    organizationId,
    role,
    skipBillingLogic = false,
    skipSeatValidation = false,
    organizationSubscriptionId,
  } = params
  const emptyBillingActions = {
    proUsageSnapshotted: false,
    proCancelledAtPeriodEnd: false,
  }

  await acquireOrganizationJoinLocksTx(tx, userId, organizationId)

  const existingMembership = await getUserOrganization(userId, tx)
  if (existingMembership?.organizationId === organizationId) {
    return {
      success: true,
      memberId: existingMembership.memberId,
      alreadyMember: true,
      billingActions: emptyBillingActions,
    }
  }
  if (existingMembership?.kind === 'team') {
    return {
      success: false,
      alreadyMember: false,
      existingOrgId: existingMembership.organizationId,
      failureCode: 'already-in-other-organization',
      error: ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE,
      billingActions: emptyBillingActions,
    }
  }

  const [[userRow], [organizationRow]] = await Promise.all([
    tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).limit(1),
    tx
      .select({
        id: organization.id,
        kind: organization.kind,
        memberWorkspacesEnabled: organization.memberWorkspacesEnabled,
      })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1),
  ])
  if (!userRow) {
    return {
      success: false,
      alreadyMember: false,
      failureCode: 'user-not-found',
      error: 'User not found',
      billingActions: emptyBillingActions,
    }
  }
  if (!organizationRow) {
    return {
      success: false,
      alreadyMember: false,
      failureCode: 'organization-not-found',
      error: 'Organization not found',
      billingActions: emptyBillingActions,
    }
  }
  /** A personal organization has exactly one member, its owner; nobody joins one. */
  if (organizationRow.kind === 'personal') {
    return {
      success: false,
      alreadyMember: false,
      failureCode: 'personal-organization',
      error: 'A personal organization cannot take members',
      billingActions: emptyBillingActions,
    }
  }

  if (isBillingEnabled && !skipSeatValidation) {
    const [organizationSubscription] = await tx
      .select({ ...getTableColumns(subscriptionTable), sponsorship: subscriptionSponsorship })
      .from(subscriptionTable)
      .leftJoin(
        subscriptionSponsorship,
        eq(subscriptionSponsorship.subscriptionId, subscriptionTable.id)
      )
      .where(
        and(
          eq(subscriptionTable.referenceId, organizationId),
          inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES),
          organizationSubscriptionId
            ? eq(subscriptionTable.id, organizationSubscriptionId)
            : undefined
        )
      )
      .orderBy(desc(subscriptionTable.periodStart), desc(subscriptionTable.id))
      .limit(1)
    if (!organizationSubscription || !isPaid(organizationSubscription.plan)) {
      return {
        success: false,
        alreadyMember: false,
        failureCode: 'no-seats-available',
        error: 'No active paid organization subscription found',
        billingActions: emptyBillingActions,
      }
    }

    // The one seat rule for every join (invitation, SSO, admin add, transfer, sign-up): committed
    // members against the cap, under the join locks. Pending invitations are counted when they are
    // issued, never here, so a join is never refused by its own invitation and joins serialize.
    const [memberCountRow] = await tx
      .select({ value: count() })
      .from(member)
      .where(eq(member.organizationId, organizationId))
    const seatCap = await resolveSeatCap(organizationSubscription, tx)
    if (seatCap.kind !== 'baseline' && (memberCountRow?.value ?? 0) >= seatCap.seats) {
      return {
        success: false,
        alreadyMember: false,
        failureCode: 'no-seats-available',
        error: 'No available organization seats',
        billingActions: emptyBillingActions,
      }
    }
  }

  const retirement =
    existingMembership?.kind === 'personal'
      ? await retirePersonalOrganizationTx(tx, {
          userId,
          targetOrganizationId: organizationId,
          actor: params.actor,
        })
      : undefined

  const memberId = generateId()
  await tx.insert(member).values({
    id: memberId,
    userId,
    organizationId,
    role,
    createdAt: new Date(),
  })
  /** Creates their member workspace, or restores the one they left behind whatever the setting. */
  if (
    organizationRow.memberWorkspacesEnabled ||
    (await hasRetiredMemberWorkspace(tx, organizationId, userId))
  ) {
    await enqueueOutboxEvent(tx, MEMBER_WORKSPACE_ENSURE_EVENT, { organizationId, userId })
  }

  const billingActions = skipBillingLogic
    ? emptyBillingActions
    : await (async () => {
        const [organizationSubscription] = await tx
          .select({ plan: subscriptionTable.plan })
          .from(subscriptionTable)
          .where(
            and(
              eq(subscriptionTable.referenceId, organizationId),
              inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES),
              organizationSubscriptionId
                ? eq(subscriptionTable.id, organizationSubscriptionId)
                : undefined
            )
          )
          .orderBy(desc(subscriptionTable.periodStart), desc(subscriptionTable.id))
          .limit(1)
        return organizationSubscription && isPaid(organizationSubscription.plan)
          ? applyPaidOrgJoinBillingTx(tx, userId, organizationId)
          : emptyBillingActions
      })()

  return {
    success: true,
    memberId,
    alreadyMember: false,
    billingActions,
    retirement,
  }
}

interface PaidOrgJoinBillingActions {
  proUsageSnapshotted: boolean
  proCancelledAtPeriodEnd: boolean
}

/**
 * Applies the billing side-effects of a user joining a paid (Team/Enterprise)
 * organization inside an existing transaction: marks the personal Pro
 * subscription `cancelAtPeriodEnd=true` and enqueues the Stripe sync via the
 * outbox. No usage is moved — ledger entity stamps already attribute
 * post-join usage to the organization and pre-join usage to the user.
 *
 * Storage follows each workspace's routed payer independently. The workspace
 * payer-change transaction transfers that workspace's durable byte ledger; a
 * membership change must never move the user's account-wide storage counter.
 *
 * Idempotent: re-running is a no-op when Pro is already flagged cancel-at-period-end.
 */
async function applyPaidOrgJoinBillingTx(
  tx: DbOrTx,
  userId: string,
  organizationId: string,
  options: { sourceOperationId?: string } = {}
): Promise<PaidOrgJoinBillingActions> {
  const actions: PaidOrgJoinBillingActions = {
    proUsageSnapshotted: false,
    proCancelledAtPeriodEnd: false,
  }

  const [personalPro] = await tx
    .select()
    .from(subscriptionTable)
    .where(
      and(
        eq(subscriptionTable.referenceId, userId),
        inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES),
        sqlIsPro(subscriptionTable.plan)
      )
    )
    .for('update')
    .limit(1)

  const alreadyPausing =
    personalPro &&
    (await isCancelAtPeriodEndSettled(
      tx,
      personalPro.id,
      Boolean(personalPro.cancelAtPeriodEnd),
      true
    ))
  if (personalPro && !alreadyPausing) {
    await tx
      .update(subscriptionTable)
      .set({ cancelAtPeriodEnd: true })
      .where(eq(subscriptionTable.id, personalPro.id))

    if (personalPro.stripeSubscriptionId) {
      await enqueueCancelAtPeriodEndSync(tx, {
        stripeSubscriptionId: personalPro.stripeSubscriptionId,
        subscriptionId: personalPro.id,
        cancelAtPeriodEnd: true,
        reason: 'joined-paid-org',
        ...(options.sourceOperationId ? { sourceOperationId: options.sourceOperationId } : {}),
      })
    }

    actions.proCancelledAtPeriodEnd = true

    logger.info('Marked personal Pro for cancellation at period end (Stripe queued)', {
      userId,
      subscriptionId: personalPro.id,
      organizationId,
    })
  }

  return actions
}

/**
 * Transaction-enlisted variant used by subscription webhooks. Keeping the
 * subscription upsert, effective-limit update, provisioning completion, and
 * existing-member Pro handling in one transaction prevents a partially
 * applied Enterprise entitlement when Stripe retries a failed delivery.
 *
 * The caller must hold the organization mutation lock before invoking this
 * helper so a concurrent member removal cannot fall between the member census
 * and the personal-Pro transition.
 */
export async function reapplyPaidOrgJoinBillingForExistingMemberTx(
  tx: DbTransaction,
  userId: string,
  organizationId: string,
  options: { sourceOperationId?: string } = {}
): Promise<PaidOrgJoinBillingActions> {
  await acquireUserBillingIdentityLock(tx, userId)
  const [orgSub] = await tx
    .select({ plan: subscriptionTable.plan })
    .from(subscriptionTable)
    .where(
      and(
        eq(subscriptionTable.referenceId, organizationId),
        inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES)
      )
    )
    .limit(1)

  if (!orgSub || !isPaid(orgSub.plan)) {
    return { proUsageSnapshotted: false, proCancelledAtPeriodEnd: false }
  }

  return applyPaidOrgJoinBillingTx(tx, userId, organizationId, options)
}

type InvitationRemovalScope = 'all' | 'external'

interface InvitationRemovalLockSnapshot {
  email: string | null
  invitationIds: string[]
  workspaceIds: string[]
}

class InvitationRemovalLockSetChangedError extends Error {
  constructor(readonly snapshot: InvitationRemovalLockSnapshot) {
    super('Invitation or workspace set changed while acquiring removal locks')
    this.name = 'InvitationRemovalLockSetChangedError'
  }
}

async function getInvitationRemovalLockSnapshot(
  executor: DbOrTx,
  params: { userId: string; organizationId: string; scope: InvitationRemovalScope }
): Promise<InvitationRemovalLockSnapshot> {
  const [targetUser] = await executor
    .select({ email: user.email })
    .from(user)
    .where(eq(user.id, params.userId))
    .limit(1)
  const workspaceRows = await executor
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.organizationId, params.organizationId))

  let invitationIds: string[] = []
  if (targetUser?.email) {
    const invitationRows = await executor
      .select({ id: invitation.id })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, params.organizationId),
          eq(invitation.status, 'pending'),
          ...(params.scope === 'external' ? [eq(invitation.membershipIntent, 'external')] : []),
          sql`lower(${invitation.email}) = lower(${targetUser.email})`
        )
      )
    invitationIds = [...new Set(invitationRows.map((row) => row.id))].sort()
  }

  return {
    email: targetUser ? normalizeEmail(targetUser.email) : null,
    invitationIds,
    workspaceIds: [...new Set(workspaceRows.map((row) => row.id))].sort(),
  }
}

export async function withInvitationSafeOrganizationAccessMutation<T>(
  params: {
    userId: string
    organizationId: string
    scope: InvitationRemovalScope
    additionalOrganizationIds?: string[]
  },
  operation: (
    tx: DbTransaction,
    locked: { workspaceIds: string[]; invitationIds: string[] }
  ) => Promise<T>
): Promise<T> {
  let candidate = await getInvitationRemovalLockSnapshot(db, params)

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await db.transaction(async (tx) => {
        await acquireInvitationMutationLocks(tx, {
          invitationIds: candidate.invitationIds,
          workspaceIds: candidate.workspaceIds,
        })
        const organizationIds = [params.organizationId, ...(params.additionalOrganizationIds ?? [])]
        await acquireOrganizationUserMutationLocks(tx, {
          userId: params.userId,
          organizationIds,
        })

        const current = await getInvitationRemovalLockSnapshot(tx, params)
        const candidateInvitations = new Set(candidate.invitationIds)
        const candidateWorkspaces = new Set(candidate.workspaceIds)
        const lockSetExpanded =
          current.email !== candidate.email ||
          current.invitationIds.some((id) => !candidateInvitations.has(id)) ||
          current.workspaceIds.some((id) => !candidateWorkspaces.has(id))
        if (lockSetExpanded) throw new InvitationRemovalLockSetChangedError(current)

        return operation(tx, {
          workspaceIds: current.workspaceIds,
          // Rows that stopped being pending while we waited are harmless: the
          // status predicate below turns them into no-ops, while their accepted
          // permissions are removed in this same transaction.
          invitationIds: candidate.invitationIds,
        })
      })
    } catch (error) {
      if (error instanceof InvitationRemovalLockSetChangedError) {
        candidate = error.snapshot
        continue
      }
      throw error
    }
  }

  throw new Error('Pending invitations changed repeatedly while removing organization access')
}

export interface OrganizationTransferCredentialDependency {
  id: string
  displayName: string
  type: string
  workspaceId: string
}

async function getOrganizationTransferCredentialDependenciesTx(
  executor: DbOrTx,
  userId: string,
  organizationId: string
): Promise<OrganizationTransferCredentialDependency[]> {
  return executor
    .select({
      id: credential.id,
      displayName: credential.displayName,
      type: credential.type,
      workspaceId: workspace.id,
    })
    .from(credential)
    .innerJoin(workspace, eq(workspace.id, credential.workspaceId))
    .leftJoin(account, eq(account.id, credential.accountId))
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        isNull(credential.organizationId),
        or(
          and(eq(credential.type, 'oauth'), eq(account.userId, userId)),
          and(eq(credential.type, 'env_personal'), eq(credential.envOwnerUserId, userId))
        )
      )
    )
}

/**
 * Source-organization credentials whose backing identity belongs to the user
 * being transferred. Ordinary credential memberships are not blockers; those
 * are revoked together with the user's source-workspace permissions.
 */
export async function getOrganizationTransferCredentialDependencies(
  userId: string,
  organizationId: string
): Promise<OrganizationTransferCredentialDependency[]> {
  return getOrganizationTransferCredentialDependenciesTx(db, userId, organizationId)
}

export interface TransferOrganizationMemberParams {
  userId: string
  sourceOrganizationId: string
  destinationOrganizationId: string
  role: 'admin' | 'member'
  usageLimitDollars?: number | null
  setBy?: string
  actor: PersonalOrganizationAuditActor
}

export interface TransferOrganizationMemberResult {
  success: boolean
  memberId?: string
  error?: string
  workspaceAccessRevoked: number
  credentialMembershipsRevoked: number
  pendingInvitationsCancelled: number
  usageCaptured: number
  /**
   * Chat runs the change stopped in its transaction. The caller delivers their Stop with
   * `deliverRunStops`: this module sits in page graphs that must not load that delivery.
   */
  stoppedRuns: StoppedRun[]
}

/**
 * Atomically transfers a non-owner between organizations. Source access and
 * departed usage are cleaned up using the same primitives as member removal;
 * the destination membership uses the canonical paid-org join path so seat
 * checks and personal-Pro handling remain webhook/outbox compatible.
 */
export async function transferUserBetweenOrganizations(
  params: TransferOrganizationMemberParams
): Promise<TransferOrganizationMemberResult> {
  const emptyResult = {
    workspaceAccessRevoked: 0,
    credentialMembershipsRevoked: 0,
    pendingInvitationsCancelled: 0,
    usageCaptured: 0,
    stoppedRuns: [],
  }
  if (params.sourceOrganizationId === params.destinationOrganizationId) {
    return {
      success: false,
      error: 'Source and destination organizations must differ',
      ...emptyResult,
    }
  }

  try {
    const transferResult = await withInvitationSafeOrganizationAccessMutation(
      {
        userId: params.userId,
        organizationId: params.sourceOrganizationId,
        additionalOrganizationIds: [params.destinationOrganizationId],
        scope: 'all',
      },
      async (tx, { workspaceIds, invitationIds }) => {
        const [sourceMembership] = await tx
          .select({ id: member.id, role: member.role })
          .from(member)
          .where(
            and(
              eq(member.userId, params.userId),
              eq(member.organizationId, params.sourceOrganizationId)
            )
          )
          .for('update')
          .limit(1)
        if (!sourceMembership) throw new Error('Source organization membership not found')
        if (sourceMembership.role === 'owner') {
          throw new Error('Transfer organization ownership before moving this user')
        }

        const credentialDependencies = await getOrganizationTransferCredentialDependenciesTx(
          tx,
          params.userId,
          params.sourceOrganizationId
        )
        if (credentialDependencies.length > 0) {
          throw new Error(
            'Reconnect or remove source-organization credentials owned by this user before transfer'
          )
        }

        const destinationSeatPolicy = await resolveOrganizationSeatPolicyTx(
          tx,
          params.destinationOrganizationId
        )

        const deleted = await tx
          .delete(member)
          .where(and(eq(member.id, sourceMembership.id), ne(member.role, 'owner')))
          .returning({ id: member.id })
        if (deleted.length === 0) {
          throw new Error('Member could not be transferred because their role changed')
        }
        await enqueueMemoryCleanup(tx, [
          {
            kind: 'organization_member',
            organizationId: params.sourceOrganizationId,
            userId: params.userId,
          },
        ])
        await removeMemberMeetings(tx, {
          organizationId: params.sourceOrganizationId,
          userId: params.userId,
        })

        const cancelledInvitations = invitationIds.length
          ? await tx
              .update(invitation)
              .set({ status: 'cancelled', updatedAt: new Date() })
              .where(
                and(
                  inArray(invitation.id, invitationIds),
                  eq(invitation.organizationId, params.sourceOrganizationId),
                  eq(invitation.status, 'pending')
                )
              )
              .returning({ id: invitation.id })
          : []

        await tx
          .delete(permissionGroupMember)
          .where(
            and(
              eq(permissionGroupMember.userId, params.userId),
              eq(permissionGroupMember.organizationId, params.sourceOrganizationId)
            )
          )

        await setOrgMemberUsageLimit(
          params.sourceOrganizationId,
          params.userId,
          null,
          params.setBy,
          tx
        )

        let workspaceAccessRevoked = 0
        let credentialMembershipsRevoked = 0
        /**
         * A retired member workspace is not handed over: it runs nothing and is restored whole if
         * they rejoin, so their resources, credentials and skills in it stay theirs until an admin
         * transfers or deletes it, or their account is deleted.
         */
        const { retiredWorkspaceIds } = await reassignOwnedOrganizationResourcesTx({
          tx,
          userId: params.userId,
          organizationId: params.sourceOrganizationId,
          workspaceIds,
        })
        const handedOverWorkspaceIds = workspaceIds.filter(
          (workspaceId) => !retiredWorkspaceIds.includes(workspaceId)
        )
        if (workspaceIds.length > 0) {
          const resourceOwnershipReassignment =
            await reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
              tx,
              workspaceIds: handedOverWorkspaceIds,
              departingUserId: params.userId,
            })
          if (resourceOwnershipReassignment.unresolved.length > 0) {
            throw new WorkspaceBillingAccountRemovalError()
          }
          const deletedPermissions = await tx
            .delete(permissions)
            .where(
              and(
                eq(permissions.userId, params.userId),
                eq(permissions.entityType, 'workspace'),
                inArray(permissions.entityId, workspaceIds)
              )
            )
            .returning({ id: permissions.id })
          workspaceAccessRevoked = deletedPermissions.length
          credentialMembershipsRevoked = await revokeWorkspaceCredentialMembershipsTx(
            tx,
            handedOverWorkspaceIds,
            params.userId
          )
          await removeWorkspaceSkillMembershipsTx(tx, handedOverWorkspaceIds, params.userId)
        }
        /** The source organization's runs this transfer ends. */
        const stoppedRuns = [
          ...(await stopLiveRunsTx(tx, {
            userId: params.userId,
            organizationId: params.sourceOrganizationId,
          })),
          ...(await stopLiveRunsTx(tx, { userId: params.userId, workspaceIds })),
        ]

        const added = await ensureUserInOrganizationTx(tx, {
          userId: params.userId,
          organizationId: params.destinationOrganizationId,
          role: params.role,
          skipSeatValidation: destinationSeatPolicy.skipSeatValidation ?? false,
          actor: params.actor,
        })
        if (!added.success || !added.memberId || added.alreadyMember) {
          throw new Error(added.error ?? 'Failed to add member to destination organization')
        }
        if (params.usageLimitDollars !== undefined) {
          await setOrgMemberUsageLimit(
            params.destinationOrganizationId,
            params.userId,
            params.usageLimitDollars,
            params.setBy,
            tx
          )
        }

        return {
          success: true,
          memberId: added.memberId,
          workspaceAccessRevoked,
          credentialMembershipsRevoked,
          pendingInvitationsCancelled: cancelledInvitations.length,
          // Nothing to capture: the member's ledger rows stay stamped to the
          // source org's period and are billed at its cycle close.
          usageCaptured: 0,
          stoppedRuns,
        }
      }
    )
    // The transferred member's fallbacks must resolve to the destination org
    // immediately, and their sessions clamp to its policy — same treatment as
    // invite acceptance. Best-effort.
    await applySessionPolicyToNewMember(params.userId, params.destinationOrganizationId)
    return transferResult
  } catch (error) {
    logger.error('Failed to transfer organization member', { ...params, error })
    return { success: false, error: getErrorMessage(error), ...emptyResult }
  }
}

const NO_BILLING_ACTIONS: RemoveMemberResult['billingActions'] = {
  usageCaptured: 0,
  proRestored: false,
  usageRestored: false,
  workspaceAccessRevoked: 0,
  pendingInvitationsCancelled: 0,
}

/** What a member removal changed, for the steps that follow its commit. */
type MemberRemovalTxResult = Awaited<ReturnType<typeof removeUserFromOrganizationTx>>

/**
 * Removes a member inside `tx`, which holds the locks that
 * {@link withInvitationSafeOrganizationAccessMutation} takes: rechecks the actor's authority,
 * deletes the (non-owner) membership, leaves the person in their own personal organization, and
 * revokes everything the membership granted. The caller runs {@link finishMemberRemoval} once `tx`
 * commits.
 */
async function removeUserFromOrganizationTx(
  tx: DbTransaction,
  params: Omit<RemoveMemberParams, 'memberId' | 'onError' | 'requireNoOrgWorkspaceAccess'> & {
    personalOrganizationsPaused: boolean
  },
  { workspaceIds, invitationIds }: { workspaceIds: string[]; invitationIds: string[] }
) {
  const {
    userId,
    organizationId,
    skipBillingLogic = false,
    revokePersonalApiKeys = false,
    spareSessionToken,
    spareSessionId,
    actorUserId,
    personalOrganizationsPaused,
  } = params
  if (actorUserId) {
    await requireMemberManagementAuthority(tx, organizationId, actorUserId, userId)
    if (actorUserId === userId)
      await assertSelfLeaveNotScimManaged({ organizationId, userId, executor: tx })
  }
  const deletedMember = await tx
    .delete(member)
    .where(
      and(
        eq(member.userId, userId),
        eq(member.organizationId, organizationId),
        ne(member.role, 'owner')
      )
    )
    .returning({ id: member.id })

  if (deletedMember.length === 0) {
    throw new OrchestrationError(
      'conflict',
      'The membership changed before removal. Refresh and try again.'
    )
  }
  await enqueueMemoryCleanup(tx, [{ kind: 'organization_member', organizationId, userId }])
  await removeMemberMeetings(tx, { organizationId, userId })
  /** Nobody is left without an organization: the person leaves into their own. */
  if (!personalOrganizationsPaused) {
    await createPersonalOrganizationTx(tx, userId, params.actor)
  }

  if (!skipBillingLogic) {
    await enqueueOutboxEvent(tx, MEMBER_BILLING_RECONCILIATION_EVENT_TYPE, {
      userId,
      organizationId,
    })
  }

  const cancelledInvitations = invitationIds.length
    ? await tx
        .update(invitation)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(
          and(
            inArray(invitation.id, invitationIds),
            eq(invitation.organizationId, organizationId),
            eq(invitation.status, 'pending')
          )
        )
        .returning({ id: invitation.id })
    : []

  // Permission groups are organization-scoped, so a departing member's group
  // membership must be cleared whenever they leave the org — including the
  // zero-workspace early return below (a group can exist with members but no
  // workspaces).
  await tx
    .delete(permissionGroupMember)
    .where(
      and(
        eq(permissionGroupMember.userId, userId),
        eq(permissionGroupMember.organizationId, organizationId)
      )
    )

  /**
   * A retired member workspace is not handed over: it runs nothing and is restored whole if
   * they rejoin, so their resources, credentials and skills in it stay theirs until an admin
   * transfers or deletes it, or their account is deleted.
   */
  const { retiredWorkspaceIds } = await reassignOwnedOrganizationResourcesTx({
    tx,
    userId,
    organizationId,
    workspaceIds,
  })
  const handedOverWorkspaceIds = workspaceIds.filter(
    (workspaceId) => !retiredWorkspaceIds.includes(workspaceId)
  )
  /**
   * Leaving ends live access at once: sessions go with the membership,
   * and any directory
   * row that described this membership is replaced by its tombstone in the
   * same commit, so the directory and the organization can never disagree
   * about who is a member.
   */
  if (revokePersonalApiKeys) await revokePersonalApiKeysTx(tx, { userId })
  await endDirectoryMembershipTx(tx, { userId, organizationId })
  /** The member's organization Assistant runs and their runs in its workspaces end with access. */
  const stoppedRuns = [
    ...(await stopLiveRunsTx(tx, { userId, organizationId })),
    ...(await stopLiveRunsTx(tx, { userId, workspaceIds })),
  ]

  if (workspaceIds.length > 0) {
    const resourceOwnershipReassignment =
      await reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
        tx,
        workspaceIds: handedOverWorkspaceIds,
        departingUserId: userId,
      })
    if (resourceOwnershipReassignment.unresolved.length > 0) {
      throw new WorkspaceBillingAccountRemovalError()
    }
  }

  await revokeUserSessionsTx(tx, {
    userId,
    ...(spareSessionToken ? { spareSessionToken } : {}),
    ...(spareSessionId ? { spareSessionId } : {}),
  })
  if (revokePersonalApiKeys) await revokeUserOAuthGrants(userId, tx)

  if (workspaceIds.length === 0) {
    return {
      workspaceIdsToRevoke: [] as string[],
      // Nothing to capture: the member's ledger rows stay stamped to
      // this org's period and are billed at its cycle close.
      usageCaptured: 0,
      credentialMembershipsRevoked: 0,
      pendingInvitationsCancelled: cancelledInvitations.length,
      stoppedRuns,
    }
  }

  const deletedPerms = await tx
    .delete(permissions)
    .where(
      and(
        eq(permissions.userId, userId),
        eq(permissions.entityType, 'workspace'),
        inArray(permissions.entityId, workspaceIds)
      )
    )
    .returning({ entityId: permissions.entityId })

  const credentialMembershipsRevoked = await revokeWorkspaceCredentialMembershipsTx(
    tx,
    handedOverWorkspaceIds,
    userId
  )
  await removeWorkspaceSkillMembershipsTx(tx, handedOverWorkspaceIds, userId)

  return {
    workspaceIdsToRevoke: deletedPerms.map((row) => row.entityId),
    usageCaptured: 0,
    credentialMembershipsRevoked,
    pendingInvitationsCancelled: cancelledInvitations.length,
    stoppedRuns,
  }
}

/** The steps after a member removal commits: cache, log, and the departed member's own billing. */
async function finishMemberRemoval(
  params: { userId: string; organizationId: string; skipBillingLogic?: boolean },
  result: MemberRemovalTxResult
): Promise<RemoveMemberResult['billingActions']> {
  const { userId, organizationId, skipBillingLogic = false } = params
  const billingActions = {
    ...NO_BILLING_ACTIONS,
    usageCaptured: result.usageCaptured,
    workspaceAccessRevoked: result.workspaceIdsToRevoke.length,
    pendingInvitationsCancelled: result.pendingInvitationsCancelled,
  }

  // The departed member's session-policy fallbacks must stop resolving to
  // this org immediately, not after the membership-cache TTL.
  invalidateMembershipCache(userId)

  logger.info('Removed member from organization', {
    organizationId,
    userId,
    workspaceAccessRevoked: result.workspaceIdsToRevoke.length,
    credentialMembershipsRevoked: result.credentialMembershipsRevoked,
    pendingInvitationsCancelled: result.pendingInvitationsCancelled,
  })

  if (!skipBillingLogic) {
    try {
      const remainingTeam = await getUserTeamMembership(userId)
      const remainingTeamSubscriptions = remainingTeam
        ? await db
            .select({ plan: subscriptionTable.plan })
            .from(subscriptionTable)
            .where(
              and(
                eq(subscriptionTable.referenceId, remainingTeam.organizationId),
                inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES)
              )
            )
        : []

      if (!remainingTeamSubscriptions.some((s) => isPaid(s.plan))) {
        const restoreResult = await restoreUserProSubscription(userId)
        billingActions.proRestored = restoreResult.restored
        billingActions.usageRestored = restoreResult.usageRestored

        await syncUsageLimitsFromSubscription(userId)
      }
    } catch (postRemoveError) {
      logger.error(
        'Immediate post-removal personal Pro restore failed; durable retry remains queued',
        {
          organizationId,
          userId,
          error: postRemoveError,
        }
      )
    }
  }

  return billingActions
}

/**
 * Remove a user from an organization with full billing logic.
 *
 * Handles:
 * - Owner removal prevention
 * - Member record deletion
 * - Pro subscription restoration when leaving a paid team
 *
 * No usage moves on departure: the member's ledger rows stay stamped to the
 * org's billing period and are billed at its cycle close.
 *
 * A failure carries its `errorCode`, so callers classify it without reading the message.
 *
 * Note: Users can only belong to one organization at a time.
 */
export async function removeUserFromOrganization(
  params: RemoveMemberParams
): Promise<RemoveMemberResult> {
  const {
    userId,
    organizationId,
    memberId,
    requireNoOrgWorkspaceAccess = false,
    onError = 'return-failure',
  } = params
  const failure = (
    errorCode: OrchestrationErrorCode,
    error: string,
    refusalCode?: ForbiddenDetailCode
  ): RemoveMemberResult => ({
    success: false,
    error,
    errorCode,
    ...(refusalCode ? { refusalCode } : {}),
    billingActions: { ...NO_BILLING_ACTIONS },
    stoppedRuns: [],
  })

  try {
    const [existingMember] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
      .limit(1)

    if (!existingMember) return failure('not_found', 'Member not found')
    if (existingMember.role === 'owner') {
      return failure('validation', 'Cannot remove organization owner')
    }

    const personalOrganizationsPaused = await isFeatureEnabled('pause-personal-organizations')
    const result = await withInvitationSafeOrganizationAccessMutation(
      { userId, organizationId, scope: 'all' },
      async (tx, locked) => {
        const { workspaceIds } = locked
        /** Checked under the membership lock, so a concurrent invite acceptance cannot race it. */
        if (requireNoOrgWorkspaceAccess && workspaceIds.length > 0) {
          const [remainingAccess] = await tx
            .select({ id: permissions.id })
            .from(permissions)
            .where(
              and(
                eq(permissions.userId, userId),
                eq(permissions.entityType, 'workspace'),
                inArray(permissions.entityId, workspaceIds)
              )
            )
            .limit(1)

          if (remainingAccess) return null
        }

        return removeUserFromOrganizationTx(tx, { ...params, personalOrganizationsPaused }, locked)
      }
    )

    if (!result) {
      logger.info('Skipped org removal: member still has workspace access', {
        organizationId,
        userId,
        memberId,
      })
      return {
        success: true,
        removed: false,
        billingActions: { ...NO_BILLING_ACTIONS },
        stoppedRuns: [],
      }
    }

    return {
      success: true,
      removed: true,
      billingActions: await finishMemberRemoval(params, result),
      stoppedRuns: result.stoppedRuns,
    }
  } catch (error) {
    if (error instanceof WorkspaceBillingAccountRemovalError) {
      return failure('validation', error.message)
    }
    if (onError === 'throw') throw error
    if (error instanceof ForbiddenOperationError) {
      return failure(error.code, error.message, error.detailCode)
    }
    if (error instanceof OrchestrationError) return failure(error.code, error.message)

    logger.error('Failed to remove user from organization', {
      userId,
      organizationId,
      memberId,
      error,
    })
    return failure('internal', 'Failed to remove user from organization')
  }
}

/**
 * The owner hands the organization to another member and leaves it, in one transaction: either
 * both happen or neither does.
 */
export async function transferOwnershipAndLeave(
  params: TransferOwnershipParams & { spareSessionId?: string }
): Promise<{
  transfer: TransferOwnershipCounts
  billingActions: RemoveMemberResult['billingActions']
  stoppedRuns: StoppedRun[]
}> {
  const { organizationId, currentOwnerUserId: userId, spareSessionId } = params
  const personalOrganizationsPaused = await isFeatureEnabled('pause-personal-organizations')
  try {
    const { transfer, removal } = await withInvitationSafeOrganizationAccessMutation(
      { userId, organizationId, scope: 'all' },
      async (tx, locked) => ({
        transfer: await transferOrganizationOwnershipTx(tx, params),
        removal: await removeUserFromOrganizationTx(
          tx,
          {
            userId,
            organizationId,
            actor: { type: 'user', userId },
            actorUserId: userId,
            personalOrganizationsPaused,
            ...(spareSessionId ? { spareSessionId } : {}),
          },
          locked
        ),
      })
    )
    logger.info('Transferred organization ownership and left', { ...params, ...transfer })
    return {
      transfer,
      billingActions: await finishMemberRemoval({ userId, organizationId }, removal),
      stoppedRuns: removal.stoppedRuns,
    }
  } catch (error) {
    if (error instanceof WorkspaceBillingAccountRemovalError) {
      throw new OrchestrationError('validation', error.message)
    }
    throw error
  }
}

/**
 * Removes a non-member's access from every workspace owned by an organization.
 * External workspace members have workspace permissions but no organization member row.
 */
export async function removeExternalUserFromOrganizationWorkspaces(params: {
  userId: string
  organizationId: string
  actorUserId?: string
}): Promise<RemoveExternalWorkspaceAccessResult> {
  const { userId, organizationId } = params
  const nothingRemoved = {
    workspaceAccessRevoked: 0,
    permissionGroupsRevoked: 0,
    credentialMembershipsRevoked: 0,
    pendingInvitationsCancelled: 0,
    stoppedRuns: [],
  }

  try {
    if (await getOrganizationMemberRole(organizationId, userId)) {
      return {
        success: false,
        error: 'User is an organization member',
        errorCode: 'conflict',
        ...nothingRemoved,
      }
    }

    const {
      workspaceAccessRevoked,
      permissionGroupsRevoked,
      credentialMembershipsRevoked,
      pendingInvitationsCancelled,
      stoppedRuns,
    } = await withInvitationSafeOrganizationAccessMutation(
      { userId, organizationId, scope: 'external' },
      async (tx, { workspaceIds, invitationIds }) => {
        if (params.actorUserId)
          await requireMemberManagementAuthority(tx, organizationId, params.actorUserId)
        const [currentMember] = await tx
          .select({ id: member.id })
          .from(member)
          .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
          .limit(1)
        if (currentMember)
          throw new OrchestrationError(
            'conflict',
            'User is now an organization member. Refresh before removing them.'
          )

        await setOrgMemberUsageLimit(organizationId, userId, null, undefined, tx)
        await enqueueMemoryCleanup(tx, [{ kind: 'organization_member', organizationId, userId }])

        const cancelledInvitations = invitationIds.length
          ? await tx
              .update(invitation)
              .set({ status: 'cancelled', updatedAt: new Date() })
              .where(
                and(
                  inArray(invitation.id, invitationIds),
                  eq(invitation.organizationId, organizationId),
                  eq(invitation.status, 'pending'),
                  eq(invitation.membershipIntent, 'external')
                )
              )
              .returning({ id: invitation.id })
          : []

        const deletedPermissionGroups = await tx
          .delete(permissionGroupMember)
          .where(
            and(
              eq(permissionGroupMember.userId, userId),
              eq(permissionGroupMember.organizationId, organizationId)
            )
          )
          .returning({ id: permissionGroupMember.id })

        /**
         * A retired member workspace is not handed over: it runs nothing and is restored whole if
         * they rejoin, so their resources, credentials and skills in it stay theirs until an admin
         * transfers or deletes it, or their account is deleted.
         */
        const { retiredWorkspaceIds } = await reassignOwnedOrganizationResourcesTx({
          tx,
          userId,
          organizationId,
          workspaceIds,
        })
        const handedOverWorkspaceIds = workspaceIds.filter(
          (workspaceId) => !retiredWorkspaceIds.includes(workspaceId)
        )

        if (workspaceIds.length === 0) {
          return {
            workspaceAccessRevoked: 0,
            permissionGroupsRevoked: deletedPermissionGroups.length,
            credentialMembershipsRevoked: 0,
            pendingInvitationsCancelled: cancelledInvitations.length,
            stoppedRuns: [],
          }
        }

        const resourceOwnershipReassignment =
          await reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
            tx,
            workspaceIds: handedOverWorkspaceIds,
            departingUserId: userId,
          })
        if (resourceOwnershipReassignment.unresolved.length > 0) {
          throw new WorkspaceBillingAccountRemovalError()
        }

        const deletedPermissions = await tx
          .delete(permissions)
          .where(
            and(
              eq(permissions.userId, userId),
              eq(permissions.entityType, 'workspace'),
              inArray(permissions.entityId, workspaceIds)
            )
          )
          .returning({ entityId: permissions.entityId })

        const credentialMembershipsRevoked = await revokeWorkspaceCredentialMembershipsTx(
          tx,
          handedOverWorkspaceIds,
          userId
        )
        await removeWorkspaceSkillMembershipsTx(tx, handedOverWorkspaceIds, userId)

        return {
          workspaceAccessRevoked: deletedPermissions.length,
          permissionGroupsRevoked: deletedPermissionGroups.length,
          credentialMembershipsRevoked,
          pendingInvitationsCancelled: cancelledInvitations.length,
          /** The member's runs in the workspaces they lose. */
          stoppedRuns: await stopLiveRunsTx(tx, { userId, workspaceIds }),
        }
      }
    )

    if (
      workspaceAccessRevoked === 0 &&
      permissionGroupsRevoked === 0 &&
      credentialMembershipsRevoked === 0 &&
      pendingInvitationsCancelled === 0
    ) {
      return {
        success: false,
        error: 'External workspace member not found',
        errorCode: 'not_found',
        workspaceAccessRevoked,
        permissionGroupsRevoked,
        credentialMembershipsRevoked,
        pendingInvitationsCancelled,
        stoppedRuns,
      }
    }

    logger.info('Removed external workspace member from organization workspaces', {
      organizationId,
      userId,
      workspaceAccessRevoked,
      permissionGroupsRevoked,
      credentialMembershipsRevoked,
      pendingInvitationsCancelled,
    })

    return {
      success: true,
      workspaceAccessRevoked,
      permissionGroupsRevoked,
      credentialMembershipsRevoked,
      pendingInvitationsCancelled,
      stoppedRuns,
    }
  } catch (error) {
    if (error instanceof OrchestrationError || isRetryableTransactionError(error)) throw error
    if (error instanceof WorkspaceBillingAccountRemovalError) {
      return {
        success: false,
        error: error.message,
        errorCode: 'validation',
        ...nothingRemoved,
      }
    }

    logger.error('Failed to remove external workspace member from organization workspaces', {
      organizationId,
      userId,
      error,
    })
    return {
      success: false,
      error: 'Failed to remove external workspace member',
      errorCode: 'internal',
      ...nothingRemoved,
    }
  }
}

export interface TransferOwnershipParams {
  organizationId: string
  currentOwnerUserId: string
  newOwnerUserId: string
}

interface TransferOwnershipCounts {
  workspacesReassigned: number
  billedAccountReassigned: number
  overageMigrated: string
  billingBlockInherited: boolean
}

interface TransferOwnershipResult extends TransferOwnershipCounts {
  success: boolean
  error?: string
}

/**
 * Hands the organization from its owner to another member inside `tx`: roles, workspace ownership
 * and billed accounts, projects, overage and billing blocks. Throws when the current owner or the
 * target membership changed; the caller holds the organization mutation lock.
 */
async function transferOrganizationOwnershipTx(
  tx: DbTransaction,
  params: TransferOwnershipParams
): Promise<TransferOwnershipCounts> {
  const { organizationId, currentOwnerUserId, newOwnerUserId } = params
  const result: TransferOwnershipCounts = {
    workspacesReassigned: 0,
    billedAccountReassigned: 0,
    overageMigrated: '0',
    billingBlockInherited: false,
  }
  await assertNoUnresolvedEnterpriseIssuance(tx, organizationId)
  const [currentOwnerMember] = await tx
    .select({ id: member.id, role: member.role })
    .from(member)
    .where(
      and(
        eq(member.organizationId, organizationId),
        eq(member.userId, currentOwnerUserId),
        eq(member.role, 'owner')
      )
    )
    .limit(1)

  if (!currentOwnerMember) {
    throw new OrchestrationError('conflict', 'Current user is not the owner of this organization')
  }

  const [newOwnerMember] = await tx
    .select({ id: member.id, role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, newOwnerUserId)))
    .limit(1)

  if (!newOwnerMember) {
    throw new OrchestrationError('validation', 'Target user is not a member of this organization')
  }

  await tx.update(member).set({ role: 'admin' }).where(eq(member.id, currentOwnerMember.id))

  await tx.update(member).set({ role: 'owner' }).where(eq(member.id, newOwnerMember.id))

  const billedWorkspaceIds = await changeOrganizationWorkspaceBilledAccountsInTx(tx, {
    organizationId,
    expectedCurrentBilledAccountUserId: currentOwnerUserId,
    billedAccountUserId: newOwnerUserId,
  })

  result.billedAccountReassigned = billedWorkspaceIds.length

  const ownerUpdate = await tx
    .update(workspace)
    .set({ ownerId: newOwnerUserId })
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.ownerId, currentOwnerUserId),
        /**
         * The previous owner's member workspace stays theirs; they remain a member. Retired
         * ones belong to someone who left, so the new owner anchors them.
         */
        or(notAnotherMembersWorkspace(newOwnerUserId), isNotNull(workspace.retiredAt))
      )
    )
    .returning({ id: workspace.id, memberUserId: workspace.memberUserId })

  result.workspacesReassigned = ownerUpdate.length
  await reassignOrganizationProjects(tx, {
    organizationId,
    fromUserId: currentOwnerUserId,
    toUserId: newOwnerUserId,
    workspaceIds: ownerUpdate.map((workspaceRow) => workspaceRow.id),
  })

  /** Billing moves for every workspace; grants skip other members' member workspaces. */
  const grantableBilledWorkspaceIds =
    billedWorkspaceIds.length === 0
      ? []
      : (
          await tx
            .select({ id: workspace.id })
            .from(workspace)
            .where(
              and(
                inArray(workspace.id, billedWorkspaceIds),
                notAnotherMembersWorkspace(newOwnerUserId)
              )
            )
        ).map((row) => row.id)
  const reassignedWorkspaceIds = Array.from(
    new Set([
      ...grantableBilledWorkspaceIds,
      ...ownerUpdate
        .filter((workspaceRow) => workspaceRow.memberUserId === null)
        .map((workspaceRow) => workspaceRow.id),
    ])
  )

  if (reassignedWorkspaceIds.length > 0) {
    const now = new Date()
    await tx
      .insert(permissions)
      .values(
        reassignedWorkspaceIds.map((workspaceId) => ({
          id: generateId(),
          userId: newOwnerUserId,
          entityType: 'workspace' as const,
          entityId: workspaceId,
          permissionType: 'admin' as const,
          createdAt: now,
          updatedAt: now,
        }))
      )
      .onConflictDoUpdate({
        target: [permissions.userId, permissions.entityType, permissions.entityId],
        set: { permissionType: 'admin', updatedAt: now },
      })
  }

  const [oldStats] = await tx
    .select({
      billedOverageThisPeriod: userStats.billedOverageThisPeriod,
      billingBlocked: userStats.billingBlocked,
      billingBlockedReason: userStats.billingBlockedReason,
    })
    .from(userStats)
    .where(eq(userStats.userId, currentOwnerUserId))
    .limit(1)

  if (oldStats) {
    await createUserStatsIfMissing(tx, newOwnerUserId)

    const overage = oldStats.billedOverageThisPeriod || '0'
    const overageNum = toNumber(toDecimal(overage))
    if (overageNum > 0) {
      await tx
        .update(userStats)
        .set({
          billedOverageThisPeriod: sql`${userStats.billedOverageThisPeriod} + ${overage}`,
        })
        .where(eq(userStats.userId, newOwnerUserId))

      await tx
        .update(userStats)
        .set({ billedOverageThisPeriod: '0' })
        .where(eq(userStats.userId, currentOwnerUserId))

      result.overageMigrated = overage
    }

    if (oldStats.billingBlocked) {
      const [newOwnerStats] = await tx
        .select({
          billingBlocked: userStats.billingBlocked,
          billingBlockedReason: userStats.billingBlockedReason,
        })
        .from(userStats)
        .where(eq(userStats.userId, newOwnerUserId))
        .limit(1)

      const newOwnerAlreadyBlocked = !!newOwnerStats?.billingBlocked
      const newOwnerReason = newOwnerStats?.billingBlockedReason ?? null
      const inheritedReason = oldStats.billingBlockedReason

      const shouldUpgradeReason =
        !newOwnerAlreadyBlocked ||
        (newOwnerReason === 'payment_failed' && inheritedReason === 'dispute')

      if (!newOwnerAlreadyBlocked) {
        await tx
          .update(userStats)
          .set({
            billingBlocked: true,
            billingBlockedReason: inheritedReason,
          })
          .where(eq(userStats.userId, newOwnerUserId))
        result.billingBlockInherited = true
      } else if (shouldUpgradeReason) {
        await tx
          .update(userStats)
          .set({ billingBlockedReason: inheritedReason })
          .where(eq(userStats.userId, newOwnerUserId))
        result.billingBlockInherited = true
      }
    }
  }

  const [orgSub] = await tx
    .select({
      id: subscriptionTable.id,
      stripeCustomerId: subscriptionTable.stripeCustomerId,
    })
    .from(subscriptionTable)
    .where(
      and(
        eq(subscriptionTable.referenceId, organizationId),
        inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES)
      )
    )
    .limit(1)

  if (orgSub?.stripeCustomerId) {
    await enqueueOutboxEvent(tx, OUTBOX_EVENT_TYPES.STRIPE_SYNC_CUSTOMER_CONTACT, {
      subscriptionId: orgSub.id,
      reason: 'ownership-transfer',
    })
  }
  return result
}

export async function transferOrganizationOwnership(
  params: TransferOwnershipParams
): Promise<TransferOwnershipResult> {
  const { organizationId, currentOwnerUserId, newOwnerUserId } = params
  const failed: TransferOwnershipResult = {
    success: false,
    workspacesReassigned: 0,
    billedAccountReassigned: 0,
    overageMigrated: '0',
    billingBlockInherited: false,
  }

  if (currentOwnerUserId === newOwnerUserId) {
    return { ...failed, error: 'New owner must differ from current owner' }
  }

  try {
    const result = await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      return transferOrganizationOwnershipTx(tx, params)
    })
    logger.info('Transferred organization ownership', { ...params, ...result })
    return { ...result, success: true }
  } catch (error) {
    logger.error('Failed to transfer organization ownership', { ...params, error })
    return { ...failed, error: getErrorMessage(error, 'Failed to transfer ownership') }
  }
}

export async function isSoleOwnerOfPaidOrganization(userId: string): Promise<{
  isBlocker: boolean
  organizationId?: string
  organizationName?: string
  plan?: string | null
}> {
  const ownerMembership = await getUserTeamMembership(userId)
  if (ownerMembership?.role !== 'owner') {
    return { isBlocker: false }
  }

  const [orgSub] = await db
    .select({ plan: subscriptionTable.plan })
    .from(subscriptionTable)
    .where(
      and(
        eq(subscriptionTable.referenceId, ownerMembership.organizationId),
        inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES)
      )
    )
    .limit(1)

  if (!orgSub || !isPaid(orgSub.plan)) {
    return { isBlocker: false }
  }

  const [orgRow] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, ownerMembership.organizationId))
    .limit(1)

  return {
    isBlocker: true,
    organizationId: ownerMembership.organizationId,
    organizationName: orgRow?.name,
    plan: orgSub.plan,
  }
}

/**
 * {@link ensureUserInOrganizationTx} in its own transaction, for callers outside one. A new member
 * then gets the treatment invitation acceptance gives: the membership cache is invalidated and
 * sessions created before the join are clamped to the organization's policy (best-effort).
 */
export async function ensureUserInOrganization(
  params: AddMemberParams
): Promise<EnsureMemberResult> {
  const result = await db.transaction((tx) => ensureUserInOrganizationTx(tx, params))
  if (result.success && !result.alreadyMember) {
    logger.info('Added user to organization', {
      userId: params.userId,
      organizationId: params.organizationId,
      role: params.role,
      memberId: result.memberId,
      billingActions: result.billingActions,
    })
    await applySessionPolicyToNewMember(params.userId, params.organizationId)
  }
  return result
}
