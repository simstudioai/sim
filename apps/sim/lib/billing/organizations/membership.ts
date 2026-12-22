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
  type MemberSeatClass,
  organization,
  permissions,
  retiredWorkspaceItemOutcome,
  subscription as subscriptionTable,
  subscriptionSponsorship,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole, isSearchOnlySeat } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { normalizeEmail } from '@sim/utils/string'
import {
  and,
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
import { removeOrganizationMemberFromAccessGrants } from '@/lib/access-grants/repository'
import { cancelPendingAccessRequestsTx } from '@/lib/access-requests/filing'
import { revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
import { invalidateMembershipCache } from '@/lib/auth/security-policy'
import { applySessionPolicyToNewMember } from '@/lib/auth/session-policy'
import { createUserStatsIfMissing, syncUsageLimitsFromSubscription } from '@/lib/billing/core/usage'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { assertNoUnresolvedEnterpriseIssuance } from '@/lib/billing/enterprise-outbox'
import {
  acquireUserBillingIdentityLock,
  userBillingIdentityLockKey,
} from '@/lib/billing/organizations/identity-lock'
import {
  clearOrgMemberUnlimitedOverrideTx,
  getOrgMemberUsageLimit,
  setOrgMemberUsageLimit,
} from '@/lib/billing/organizations/member-limits'
import { MEMBER_BILLING_RECONCILIATION_EVENT_TYPE } from '@/lib/billing/organizations/membership-reconciliation-event'
import {
  findOrganizationSharedResourceSuccessor,
  reassignOrganizationSharedResourcesTx,
} from '@/lib/billing/organizations/resource-handoff'
import { resolveOrganizationSeatPolicyTx } from '@/lib/billing/organizations/seat-policy'
import { countMemberSeats, memberUsesSeat } from '@/lib/billing/organizations/seat-usage'
import { isPaid, sqlIsPro } from '@/lib/billing/plan-helpers'
import { changeOrganizationWorkspaceBilledAccountsInTx } from '@/lib/billing/storage/payer-transfer'
import { ENTITLED_SUBSCRIPTION_STATUSES } from '@/lib/billing/subscriptions/utils'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import { resolveSeatCap, validateSeatAvailability } from '@/lib/billing/validation/seat-management'
import { OUTBOX_EVENT_TYPES } from '@/lib/billing/webhooks/outbox-events'
import {
  enqueueCancelAtPeriodEndSync,
  isCancelAtPeriodEndSettled,
} from '@/lib/billing/webhooks/subscription-sync'
import { type ForbiddenDetailCode, ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { revokeWorkspaceCredentialMembershipsTx } from '@/lib/credentials/access'
import {
  acquireAdvisoryXactLock,
  acquireAdvisoryXactLocks,
  setLockTimeout,
} from '@/lib/db/advisory-locks'
import { isRetryableTransactionError } from '@/lib/db/transaction'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import { removeMemberMeetings } from '@/lib/meetings/membership'
import { stopLiveRunsTx, type StoppedRun } from '@/lib/mothership/async-runs/repository'
import { enqueueMemoryCleanup } from '@/lib/mothership/memories/cleanup-outbox'
import { requireMemberManagementAuthority } from '@/lib/organizations/members/authority'
import {
  revokePersonalApiKeysTx,
  revokeUserSessionsTx,
} from '@/lib/organizations/members/revocation'
import { assertRoleFitsSeatClass } from '@/lib/organizations/members/seat-class'
import { clearPostponedJoinTx } from '@/lib/organizations/postponed-join'
import { reassignOrganizationProjects } from '@/lib/projects/membership'
import {
  handoffProjectsForOrganizationDepartureTx,
  lockProjectsForResourceDepartureTx,
} from '@/lib/projects/resource-handoff'
import { endDirectoryMembershipTx } from '@/lib/scim/identity/end-directory-membership'
import { assertSelfLeaveNotScimManaged } from '@/lib/scim/managed-membership'
import { removeWorkspaceSkillMembershipsTx } from '@/lib/skills/access'
import { stopMemberImports } from '@/lib/source-import/membership'
import { revokeSearchOnlyMemberAccessTx } from '@/lib/workspaces/access/workspace-access'
import { MEMBER_WORKSPACE_ENSURE_EVENT } from '@/lib/workspaces/member-workspaces/events'
import { notAnotherMembersWorkspace } from '@/lib/workspaces/member-workspaces/scope'
import { reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx } from '@/lib/workspaces/resource-handoff'
import { announceRetiredWorkspacesTx } from '@/lib/workspaces/retirement/notice'
import { hasRetiredMemberWorkspace } from '@/lib/workspaces/retirement/state'
import { WorkspaceBillingAccountRemovalError } from '@/lib/workspaces/utils'

export { WORKSPACE_BILLING_ACCOUNT_REMOVAL_ERROR } from '@/lib/workspaces/utils'

const logger = createLogger('OrganizationMembership')

const ORG_MEMBERSHIP_LOCK_TIMEOUT_MS = 5_000

const organizationMutationKey = (organizationId: string) =>
  `organization-mutation:${organizationId}`

const orgMembershipKey = (userId: string, organizationId: string) => `${userId}:${organizationId}`

/**
 * How a transaction holds `organization-mutation:<org>`.
 *
 * `exclusive` is for work that changes something organization-wide: the owner, a member's role,
 * a removal or move, the plan or a setting. `shared` is for work that changes only one person's
 * standing and reads organization state that every such change takes `exclusive` to write; the
 * per-user locks then order it against other work on the same person, and the seat lock orders
 * its seat decision against other shared admissions. A transaction picks one mode before its
 * first acquisition: asking for `exclusive` while holding `shared` waits on every other shared
 * holder, and two such upgrades deadlock.
 */
export type OrganizationLockMode = 'exclusive' | 'shared'

/** Serializes organization-wide owner, seat, move, and membership decisions. */
export async function acquireOrganizationMutationLock(
  tx: DbTransaction,
  organizationId: string,
  mode: OrganizationLockMode = 'exclusive'
): Promise<void> {
  if (mode === 'shared') {
    await acquireSharedOrganizationMutationLock(tx, organizationId)
    return
  }
  await setLockTimeout(tx, ORG_MEMBERSHIP_LOCK_TIMEOUT_MS)
  await acquireAdvisoryXactLock(
    tx,
    'organization_mutation',
    organizationMutationKey(organizationId)
  )
}

/**
 * Orders seat decisions: counting members against a fixed seat cap and inserting the new one.
 * Taken by every admission that validates seats, after its organization and per-user locks.
 * Under the exclusive organization lock nobody else can hold it, so it only ever orders shared
 * admissions against each other. No advisory lock is acquired after it.
 */
async function acquireOrganizationSeatLock(
  tx: DbTransaction,
  organizationId: string
): Promise<void> {
  await acquireAdvisoryXactLock(tx, 'organization_seats', `organization-seats:${organizationId}`)
}

/**
 * Holds off everything {@link acquireOrganizationMutationLock} serializes, without holding off
 * others that take this. For a transaction that locks several memberships, which would otherwise
 * deadlock with one that changes them.
 */
export async function acquireSharedOrganizationMutationLock(
  tx: DbTransaction,
  organizationId: string
): Promise<void> {
  await setLockTimeout(tx, ORG_MEMBERSHIP_LOCK_TIMEOUT_MS)
  await acquireAdvisoryXactLocks(tx, 'organization_mutation', [
    { key: organizationMutationKey(organizationId), shared: true },
  ])
}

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
  await setLockTimeout(tx, ORG_MEMBERSHIP_LOCK_TIMEOUT_MS)
  await acquireAdvisoryXactLock(
    tx,
    'organization_membership',
    orgMembershipKey(userId, organizationId)
  )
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
 *
 * Every lock is taken in one statement, each waiting at most 5s, so a batch that projects many
 * people under the organization lock holds it for as few round trips as possible.
 */
export async function acquireOrganizationUserMutationLocks(
  tx: DbTransaction,
  params: {
    userId: string
    organizationIds: string[]
    organizationLock?: OrganizationLockMode
  }
): Promise<void> {
  const organizationIds = [...new Set(params.organizationIds)].sort()
  const sharedOrganizationLock = params.organizationLock === 'shared'
  await setLockTimeout(tx, ORG_MEMBERSHIP_LOCK_TIMEOUT_MS)
  await acquireAdvisoryXactLocks(tx, 'organization_user_mutation', [
    ...organizationIds.map((organizationId) => ({
      key: organizationMutationKey(organizationId),
      shared: sharedOrganizationLock,
    })),
    { key: userBillingIdentityLockKey(params.userId), shared: false },
    ...organizationIds.map((organizationId) => ({
      key: orgMembershipKey(params.userId, organizationId),
      shared: false,
    })),
  ])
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

    const organizationMemberships = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(and(eq(member.userId, userId), memberUsesSeat))
    if (organizationMemberships.length > 0) {
      const paidOrganizationSubscriptions = await tx
        .select({ plan: subscriptionTable.plan })
        .from(subscriptionTable)
        .where(
          and(
            inArray(
              subscriptionTable.referenceId,
              organizationMemberships.map((membership) => membership.organizationId)
            ),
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
   * True when an entitled paid organization covers this user, which it does not do for its
   * Search-only members — regardless of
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
    const memberships = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(and(eq(member.userId, userId), memberUsesSeat))
    if (memberships.length === 0) return

    const organizationSubscriptions = await tx
      .select({ plan: subscriptionTable.plan, referenceId: subscriptionTable.referenceId })
      .from(subscriptionTable)
      .where(
        and(
          inArray(
            subscriptionTable.referenceId,
            memberships.map((membership) => membership.organizationId)
          ),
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
  /** Skip Pro snapshot/cancellation logic (default: false) */
  skipBillingLogic?: boolean
  /** Skip seat validation (default: false) */
  skipSeatValidation?: boolean
  /** Restrict billing decisions to an already-resolved entitled organization subscription. */
  organizationSubscriptionId?: string
  /** When provided, the acceptor's own pending invitation is excluded from the seat count during validation. */
  acceptingInvitationId?: string
  /**
   * `shared` lets admissions into one organization run side by side; only their seat decisions
   * are ordered. The rest of the caller's transaction must then never need the exclusive lock.
   * See {@link OrganizationLockMode}.
   */
  organizationLock?: OrganizationLockMode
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
}

export interface RemoveMemberParams {
  userId: string
  organizationId: string
  memberId: string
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
  workspaceAccessRevoked: number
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
  | 'already-member'
  | 'already-in-other-organization'
  | 'no-seats-available'

interface OrganizationDeparture {
  tx: DbTransaction
  userId: string
  organizationId: string
  workspaceIds: string[]
  /**
   * `ends` for a member who leaves. `stays` for one who loses only the workspaces: what they own in
   * the organization itself (Sim links, chat attachments) stays theirs, and no notice says that
   * they left. `none` for an outside collaborator.
   */
  membership: 'ends' | 'stays' | 'none'
}

/**
 * Starts the retention of a departing member's workspaces that were already retired and kept
 * because they were still a member, rather than leaving it already spent. Returns them.
 */
async function restartKeptWorkspaceRetentionTx(
  tx: DbTransaction,
  {
    userId,
    organizationId,
    workspaceIds,
    retiredAt,
  }: { userId: string; organizationId: string; workspaceIds: string[]; retiredAt: Date }
): Promise<string[]> {
  const kept = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNotNull(workspace.retiredAt),
        isNull(workspace.archivedAt),
        inArray(workspace.id, workspaceIds)
      )
    )
    .for('no key update')
  const ids = kept.map((row) => row.id)
  if (ids.length === 0) return ids
  /** Items already moved out follow this retirement; an earlier one keeps its own records. */
  await tx
    .update(retiredWorkspaceItemOutcome)
    .set({ retiredAt })
    .where(
      and(
        inArray(retiredWorkspaceItemOutcome.sourceWorkspaceId, ids),
        sql`${retiredWorkspaceItemOutcome.retiredAt} = (SELECT kept.retired_at FROM ${workspace} AS kept WHERE kept.id = ${retiredWorkspaceItemOutcome.sourceWorkspaceId})`
      )
    )
  await tx
    .update(workspace)
    .set({ retiredAt, updatedAt: retiredAt })
    .where(inArray(workspace.id, ids))
  return ids
}

async function reassignOwnedOrganizationResourcesTx({
  tx,
  userId,
  organizationId,
  workspaceIds,
  membership,
}: OrganizationDeparture) {
  /** Project gates precede the workspace owner rewrite, the order file writers lock in. */
  if (workspaceIds.length > 0) await lockProjectsForResourceDepartureTx(tx, workspaceIds)
  const ownerId =
    membership === 'stays'
      ? await findOrganizationSharedResourceSuccessor(tx, organizationId, userId, true)
      : await reassignOrganizationSharedResourcesTx(tx, organizationId, userId)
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
  const retiredAt = new Date()
  const restarted =
    membership === 'ends'
      ? await restartKeptWorkspaceRetentionTx(tx, {
          userId,
          organizationId,
          workspaceIds,
          retiredAt,
        })
      : []
  const newlyRetired = await tx
    .update(workspace)
    .set({ retiredAt, updatedAt: retiredAt })
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNull(workspace.retiredAt),
        inArray(workspace.id, workspaceIds)
      )
    )
    .returning({ id: workspace.id })
  if (membership !== 'stays') {
    await announceRetiredWorkspacesTx(tx, {
      organizationId,
      memberUserId: userId,
      retiredAt,
      workspaceIds: [...restarted, ...newlyRetired.map((row) => row.id)],
    })
  }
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
 * Ends a person's access to the organization's workspaces, handing what they own there to the
 * organization owner. Holds the locks of {@link withInvitationSafeOrganizationAccessMutation}.
 *
 * A retired member workspace is not handed over: it runs nothing and is restored whole if they
 * come back, so their resources, credentials and skills in it stay theirs until an admin transfers
 * or deletes it, or their account is deleted.
 */
export async function endOrganizationWorkspaceAccessTx(
  departure: OrganizationDeparture
): Promise<{ workspaceAccessRevoked: number; credentialMembershipsRevoked: number }> {
  const { tx, userId, workspaceIds } = departure
  const { retiredWorkspaceIds } = await reassignOwnedOrganizationResourcesTx(departure)
  if (workspaceIds.length === 0) {
    return { workspaceAccessRevoked: 0, credentialMembershipsRevoked: 0 }
  }
  const handedOverWorkspaceIds = workspaceIds.filter(
    (workspaceId) => !retiredWorkspaceIds.includes(workspaceId)
  )
  const handoff = await reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
    tx,
    workspaceIds: handedOverWorkspaceIds,
    departingUserId: userId,
  })
  if (handoff.unresolved.length > 0) throw new WorkspaceBillingAccountRemovalError()
  const deletedPermissions = await tx
    .delete(permissions)
    .where(
      and(
        eq(permissions.userId, userId),
        eq(permissions.entityType, 'workspace'),
        inArray(permissions.entityId, workspaceIds)
      )
    )
    .returning({ id: permissions.id })
  const credentialMembershipsRevoked = await revokeWorkspaceCredentialMembershipsTx(
    tx,
    handedOverWorkspaceIds,
    userId
  )
  await removeWorkspaceSkillMembershipsTx(tx, handedOverWorkspaceIds, userId)
  return { workspaceAccessRevoked: deletedPermissions.length, credentialMembershipsRevoked }
}

interface MembershipValidationResult {
  canAdd: boolean
  reason?: string
  failureCode?: MembershipAdditionFailureCode
  existingOrgId?: string
  seatValidation?: {
    currentSeats: number
    maxSeats: number
    availableSeats: number
  }
}

const NO_SEATS_MESSAGE = 'No available organization seats'
const NO_PAID_SUBSCRIPTION_MESSAGE = 'No active paid organization subscription found'

/** The organization's entitled subscription, or the named one of them. */
function selectEntitledSubscription(
  tx: DbTransaction,
  organizationId: string,
  subscriptionId: string | undefined
) {
  return tx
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
        subscriptionId ? eq(subscriptionTable.id, subscriptionId) : undefined
      )
    )
    .orderBy(desc(subscriptionTable.periodStart), desc(subscriptionTable.id))
    .limit(1)
}

/**
 * Whether every seat under `seatCap` is used. The seat lock is held from the count until commit,
 * so no other admission counts before this one's seat is visible; only the writes that take the
 * seat may follow it.
 */
async function isSeatCapReachedTx(
  tx: DbTransaction,
  organizationId: string,
  seatCap: Awaited<ReturnType<typeof resolveSeatCap>>
): Promise<boolean> {
  if (seatCap.kind === 'baseline') return false
  await acquireOrganizationSeatLock(tx, organizationId)
  return (await countMemberSeats(tx, organizationId)) >= seatCap.seats
}

/**
 * Lets a current member start using a seat, by the rules a join is admitted under, or refuses as a
 * join would be. The caller holds the organization and per-user locks, and commits the seat in the
 * same transaction. Pauses the member's personal Pro, which the organization now covers, and
 * queues their member workspace: a new one, or the retired one they had.
 */
export async function admitMemberToSeatTx(
  tx: DbTransaction,
  { userId, organizationId }: { userId: string; organizationId: string }
): Promise<void> {
  if (isBillingEnabled) {
    const { skipSeatValidation, organizationSubscriptionId } =
      await resolveOrganizationSeatPolicyTx(tx, organizationId)
    const [subscription] = await selectEntitledSubscription(
      tx,
      organizationId,
      organizationSubscriptionId
    )
    if (!subscription || !isPaid(subscription.plan)) {
      throw new OrchestrationError('conflict', NO_PAID_SUBSCRIPTION_MESSAGE)
    }
    if (
      !skipSeatValidation &&
      (await isSeatCapReachedTx(tx, organizationId, await resolveSeatCap(subscription, tx)))
    ) {
      throw new OrchestrationError('conflict', NO_SEATS_MESSAGE)
    }
    await applyPaidOrgJoinBillingTx(tx, userId, organizationId)
  }
  await enqueueOutboxEvent(tx, MEMBER_WORKSPACE_ENSURE_EVENT, { organizationId, userId })
}

/**
 * Transaction-enlisted invitation acceptance path. Membership, personal-Pro
 * handling, invitation status, and workspace permissions all commit or roll
 * back together in the caller's transaction.
 */
export async function ensureUserInOrganizationTx(
  tx: DbTransaction,
  params: AddMemberParams & {
    /**
     * `search` joins without a seat, a member workspace, or any change to the person's own plan.
     * Defaults to `platform`; someone who is already a member keeps the class they have.
     */
    seatClass?: MemberSeatClass
  }
): Promise<EnsureMemberResult> {
  const {
    userId,
    organizationId,
    role,
    seatClass = 'platform',
    skipBillingLogic = false,
    skipSeatValidation = false,
    organizationSubscriptionId,
    organizationLock,
  } = params
  const emptyBillingActions = {
    proUsageSnapshotted: false,
    proCancelledAtPeriodEnd: false,
  }

  assertRoleFitsSeatClass(role, seatClass)
  const searchOnly = isSearchOnlySeat(seatClass)
  await acquireOrganizationUserMutationLocks(tx, {
    userId,
    organizationIds: [organizationId],
    organizationLock,
  })

  const existingMemberships = await tx
    .select({ id: member.id, organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))

  const sameOrganization = existingMemberships.find(
    (membership) => membership.organizationId === organizationId
  )
  if (sameOrganization) {
    return {
      success: true,
      memberId: sameOrganization.id,
      alreadyMember: true,
      billingActions: emptyBillingActions,
    }
  }
  if (existingMemberships.length > 0) {
    return {
      success: false,
      alreadyMember: false,
      existingOrgId: existingMemberships[0].organizationId,
      failureCode: 'already-in-other-organization',
      error:
        'User is already a member of another organization. Users can only belong to one organization at a time.',
      billingActions: emptyBillingActions,
    }
  }

  const [[userRow], [organizationRow]] = await Promise.all([
    tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).limit(1),
    tx
      .select({
        id: organization.id,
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

  const validatesSeats = isBillingEnabled && !skipSeatValidation
  const [organizationSubscription] =
    validatesSeats || !skipBillingLogic
      ? await selectEntitledSubscription(tx, organizationId, organizationSubscriptionId)
      : []

  let seatCap: Awaited<ReturnType<typeof resolveSeatCap>> | undefined
  if (validatesSeats) {
    if (!organizationSubscription || !isPaid(organizationSubscription.plan)) {
      return {
        success: false,
        alreadyMember: false,
        failureCode: 'no-seats-available',
        error: NO_PAID_SUBSCRIPTION_MESSAGE,
        billingActions: emptyBillingActions,
      }
    }

    if (!searchOnly) seatCap = await resolveSeatCap(organizationSubscription, tx)
  }

  /** Read before any seat is taken, so the seat-ordered section below is only the count and the writes. */
  const queuesMemberWorkspace =
    !searchOnly &&
    (organizationRow.memberWorkspacesEnabled ||
      (await hasRetiredMemberWorkspace(tx, organizationId, userId)))
  const joinsPaidOrganization =
    !searchOnly &&
    !skipBillingLogic &&
    Boolean(organizationSubscription && isPaid(organizationSubscription.plan))

  // Acceptance validates only committed members. Pending invitations never
  // reserve Enterprise capacity; serialized acceptances consume seats one by one.
  if (seatCap && (await isSeatCapReachedTx(tx, organizationId, seatCap))) {
    return {
      success: false,
      alreadyMember: false,
      failureCode: 'no-seats-available',
      error: NO_SEATS_MESSAGE,
      billingActions: emptyBillingActions,
    }
  }

  const memberId = generateId()
  await tx.insert(member).values({
    id: memberId,
    userId,
    organizationId,
    role,
    seatClass,
    createdAt: new Date(),
  })
  await clearPostponedJoinTx(tx, userId)
  if (searchOnly) await revokeSearchOnlyMemberAccessTx(tx, { organizationId, userId })
  /** Creates their member workspace, or restores the one they left behind whatever the setting. */
  if (queuesMemberWorkspace) {
    await enqueueOutboxEvent(tx, MEMBER_WORKSPACE_ENSURE_EVENT, { organizationId, userId })
  }

  const billingActions = joinsPaidOrganization
    ? await applyPaidOrgJoinBillingTx(tx, userId, organizationId)
    : emptyBillingActions

  return {
    success: true,
    memberId,
    alreadyMember: false,
    billingActions,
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
 * A Search-only member's own plan is left alone.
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
  const membership = await getUserOrganization(userId, tx)
  if (isSearchOnlySeat(membership?.seatClass)) {
    return { proUsageSnapshotted: false, proCancelledAtPeriodEnd: false }
  }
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
          .select({ id: member.id, role: member.role, seatClass: member.seatClass })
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
        await stopMemberImports(tx, {
          organizationId: params.sourceOrganizationId,
          userId: params.userId,
        })

        await removeOrganizationMemberFromAccessGrants(
          tx,
          params.sourceOrganizationId,
          params.userId
        )

        await setOrgMemberUsageLimit(
          params.sourceOrganizationId,
          params.userId,
          null,
          params.setBy,
          tx
        )

        const { workspaceAccessRevoked, credentialMembershipsRevoked } =
          await endOrganizationWorkspaceAccessTx({
            tx,
            userId: params.userId,
            organizationId: params.sourceOrganizationId,
            workspaceIds,
            membership: 'ends',
          })
        /**
         * After the handoff: deleting a workspace locks its project and row before it cancels its
         * invitations and requests, so cancelling them first here would deadlock with it.
         */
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

        await cancelPendingAccessRequestsTx(tx, {
          organizationId: params.sourceOrganizationId,
          requesterId: params.userId,
          reason: 'They left the organization.',
        })
        /** The source directory's row for them ends with the membership, as on removal. */
        await endDirectoryMembershipTx(tx, {
          userId: params.userId,
          organizationId: params.sourceOrganizationId,
        })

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
          /** Making them an admin there gives a Search-only member a seat. */
          seatClass: isOrgAdminRole(params.role) ? 'platform' : sourceMembership.seatClass,
          skipSeatValidation: destinationSeatPolicy.skipSeatValidation ?? false,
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
 * Note: Users can only belong to one organization at a time.
 */
export async function removeUserFromOrganization(
  params: RemoveMemberParams
): Promise<RemoveMemberResult> {
  const {
    userId,
    organizationId,
    memberId,
    skipBillingLogic = false,
    requireNoOrgWorkspaceAccess = false,
    revokePersonalApiKeys = false,
    spareSessionToken,
    spareSessionId,
    actorUserId,
    onError = 'return-failure',
  } = params

  const billingActions = {
    usageCaptured: 0,
    proRestored: false,
    usageRestored: false,
    workspaceAccessRevoked: 0,
    pendingInvitationsCancelled: 0,
  }

  try {
    const [existingMember] = await db
      .select({
        id: member.id,
        userId: member.userId,
        role: member.role,
      })
      .from(member)
      .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
      .limit(1)

    if (!existingMember) {
      return { success: false, error: 'Member not found', billingActions, stoppedRuns: [] }
    }

    if (existingMember.role === 'owner') {
      return {
        success: false,
        error: 'Cannot remove organization owner',
        billingActions,
        stoppedRuns: [],
      }
    }

    const result = await withInvitationSafeOrganizationAccessMutation(
      { userId, organizationId, scope: 'all' },
      async (tx, { workspaceIds, invitationIds }) => {
        if (actorUserId) {
          await requireMemberManagementAuthority(tx, organizationId, actorUserId, userId)
          if (actorUserId === userId)
            await assertSelfLeaveNotScimManaged({ organizationId, userId, executor: tx })
        }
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

          if (remainingAccess) {
            return { skipped: true as const }
          }
        }

        const deletedMember = await tx
          .delete(member)
          .where(and(eq(member.id, memberId), ne(member.role, 'owner')))
          .returning({ id: member.id })

        if (deletedMember.length === 0) {
          throw new OrchestrationError(
            'conflict',
            'The membership changed before removal. Refresh and try again.'
          )
        }
        await enqueueMemoryCleanup(tx, [{ kind: 'organization_member', organizationId, userId }])
        await removeMemberMeetings(tx, { organizationId, userId })
        await stopMemberImports(tx, { organizationId, userId })

        if (!skipBillingLogic) {
          await enqueueOutboxEvent(tx, MEMBER_BILLING_RECONCILIATION_EVENT_TYPE, {
            userId,
            organizationId,
          })
        }

        await removeOrganizationMemberFromAccessGrants(tx, organizationId, userId)
        await clearOrgMemberUnlimitedOverrideTx(tx, organizationId, userId)

        const { workspaceAccessRevoked, credentialMembershipsRevoked } =
          await endOrganizationWorkspaceAccessTx({
            tx,
            userId,
            organizationId,
            workspaceIds,
            membership: 'ends',
          })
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

        /**
         * After the handoff: deleting a workspace locks its project and row before it cancels its
         * invitations and requests, so cancelling them first here would deadlock with it.
         */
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

        await cancelPendingAccessRequestsTx(tx, {
          organizationId,
          requesterId: userId,
          reason: 'They left the organization.',
        })

        await revokeUserSessionsTx(tx, {
          userId,
          ...(spareSessionToken ? { spareSessionToken } : {}),
          ...(spareSessionId ? { spareSessionId } : {}),
        })
        if (revokePersonalApiKeys) await revokeUserOAuthGrants(userId, tx)

        return {
          skipped: false as const,
          workspaceAccessRevoked,
          // Nothing to capture: the member's ledger rows stay stamped to
          // this org's period and are billed at its cycle close.
          usageCaptured: 0,
          credentialMembershipsRevoked,
          pendingInvitationsCancelled: cancelledInvitations.length,
          stoppedRuns,
        }
      }
    )

    if (result.skipped) {
      logger.info('Skipped org removal: member still has workspace access', {
        organizationId,
        userId,
        memberId,
      })
      return { success: true, removed: false, billingActions, stoppedRuns: [] }
    }

    billingActions.usageCaptured = result.usageCaptured
    billingActions.workspaceAccessRevoked = result.workspaceAccessRevoked
    billingActions.pendingInvitationsCancelled = result.pendingInvitationsCancelled

    // The departed member's session-policy fallbacks must stop resolving to
    // this org immediately, not after the membership-cache TTL.
    invalidateMembershipCache(userId)

    logger.info('Removed member from organization', {
      organizationId,
      userId,
      memberId,
      workspaceAccessRevoked: result.workspaceAccessRevoked,
      credentialMembershipsRevoked: result.credentialMembershipsRevoked,
      pendingInvitationsCancelled: result.pendingInvitationsCancelled,
    })

    if (!skipBillingLogic) {
      try {
        const remainingPaidTeams = await db
          .select({ orgId: member.organizationId })
          .from(member)
          .where(eq(member.userId, userId))

        let hasAnyPaidTeam = false
        if (remainingPaidTeams.length > 0) {
          const orgIds = remainingPaidTeams.map((m) => m.orgId)
          const orgPaidSubs = await db
            .select()
            .from(subscriptionTable)
            .where(
              and(
                inArray(subscriptionTable.referenceId, orgIds),
                inArray(subscriptionTable.status, ENTITLED_SUBSCRIPTION_STATUSES)
              )
            )

          hasAnyPaidTeam = orgPaidSubs.some((s) => isPaid(s.plan))
        }

        if (!hasAnyPaidTeam) {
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

    return { success: true, removed: true, billingActions, stoppedRuns: result.stoppedRuns }
  } catch (error) {
    if (error instanceof WorkspaceBillingAccountRemovalError) {
      return { success: false, error: error.message, billingActions, stoppedRuns: [] }
    }
    if (onError === 'throw') throw error
    if (error instanceof ForbiddenOperationError) {
      return {
        success: false,
        error: error.message,
        refusalCode: error.detailCode,
        billingActions,
        stoppedRuns: [],
      }
    }

    logger.error('Failed to remove user from organization', {
      userId,
      organizationId,
      memberId,
      error,
    })
    return {
      success: false,
      error: 'Failed to remove user from organization',
      billingActions,
      stoppedRuns: [],
    }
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
    credentialMembershipsRevoked: 0,
    pendingInvitationsCancelled: 0,
    stoppedRuns: [],
  }

  try {
    const [existingMember] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
      .limit(1)

    if (existingMember) {
      return {
        success: false,
        error: 'User is an organization member',
        ...nothingRemoved,
      }
    }

    const {
      workspaceAccessRevoked,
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

        await removeOrganizationMemberFromAccessGrants(tx, organizationId, userId)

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
          membership: 'none',
        })
        const handedOverWorkspaceIds = workspaceIds.filter(
          (workspaceId) => !retiredWorkspaceIds.includes(workspaceId)
        )

        const resourceOwnershipReassignment =
          await reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
            tx,
            workspaceIds: handedOverWorkspaceIds,
            departingUserId: userId,
          })
        if (resourceOwnershipReassignment.unresolved.length > 0) {
          throw new WorkspaceBillingAccountRemovalError()
        }

        /**
         * After the handoff: deleting a workspace locks its project and row before it cancels its
         * invitations and requests, so cancelling them first here would deadlock with it.
         */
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

        if (workspaceIds.length === 0) {
          return {
            workspaceAccessRevoked: 0,
            credentialMembershipsRevoked: 0,
            pendingInvitationsCancelled: cancelledInvitations.length,
            stoppedRuns: [],
          }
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
          credentialMembershipsRevoked,
          pendingInvitationsCancelled: cancelledInvitations.length,
          /** The member's runs in the workspaces they lose. */
          stoppedRuns: await stopLiveRunsTx(tx, { userId, workspaceIds }),
        }
      }
    )

    if (
      workspaceAccessRevoked === 0 &&
      credentialMembershipsRevoked === 0 &&
      pendingInvitationsCancelled === 0
    ) {
      return {
        success: false,
        error: 'External workspace member not found',
        workspaceAccessRevoked,
        credentialMembershipsRevoked,
        pendingInvitationsCancelled,
        stoppedRuns,
      }
    }

    logger.info('Removed external workspace member from organization workspaces', {
      organizationId,
      userId,
      workspaceAccessRevoked,
      credentialMembershipsRevoked,
      pendingInvitationsCancelled,
    })

    return {
      success: true,
      workspaceAccessRevoked,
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
      ...nothingRemoved,
    }
  }
}

export interface TransferOwnershipParams {
  organizationId: string
  currentOwnerUserId: string
  newOwnerUserId: string
}

export interface TransferOwnershipResult {
  success: boolean
  error?: string
  workspacesReassigned: number
  billedAccountReassigned: number
  overageMigrated: string
  billingBlockInherited: boolean
  /** The new owner's own member limit, in credits, that the transfer removed; null when they had none. */
  newOwnerCreditLimitCleared: number | null
  /** Whether the former owner was set to "No limit" because the organization default would now cover them. */
  formerOwnerSetToNoLimit: boolean
}

/**
 * Makes another member the owner and the former owner an admin, moving what is billed to the owner.
 *
 * Automated work is attributed to the owner, so the new owner's own member limit is removed, and
 * the former owner, whose usage this period includes that work, is exempted from the organization's
 * default limit unless they have a setting of their own (SIM-1544). An admin can change either, and
 * removing the former owner ends the exemption ({@link clearOrgMemberUnlimitedOverrideTx}).
 */
export async function transferOrganizationOwnership(
  params: TransferOwnershipParams
): Promise<TransferOwnershipResult> {
  const { organizationId, currentOwnerUserId, newOwnerUserId } = params

  const result: TransferOwnershipResult = {
    success: false,
    workspacesReassigned: 0,
    billedAccountReassigned: 0,
    overageMigrated: '0',
    billingBlockInherited: false,
    newOwnerCreditLimitCleared: null,
    formerOwnerSetToNoLimit: false,
  }

  if (currentOwnerUserId === newOwnerUserId) {
    return { ...result, success: false, error: 'New owner must differ from current owner' }
  }

  try {
    await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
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
        throw new Error('Current user is not the owner of this organization')
      }

      const [newOwnerMember] = await tx
        .select({ id: member.id, role: member.role, seatClass: member.seatClass })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, newOwnerUserId)))
        .limit(1)

      if (!newOwnerMember) {
        throw new Error('Target user is not a member of this organization')
      }
      assertRoleFitsSeatClass('owner', newOwnerMember.seatClass)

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

      /**
       * After the usage rows: writing a limit locks the organization row through its foreign key,
       * and billing settlement locks usage rows before the organization.
       */
      const newOwnerLimit = await getOrgMemberUsageLimit(organizationId, newOwnerUserId, tx)
      if (newOwnerLimit.memberLimit !== null) {
        await setOrgMemberUsageLimit(organizationId, newOwnerUserId, null, undefined, tx)
        result.newOwnerCreditLimitCleared = dollarsToCredits(newOwnerLimit.memberLimit)
      }
      const formerOwnerLimit = await getOrgMemberUsageLimit(organizationId, currentOwnerUserId, tx)
      if (formerOwnerLimit.source === 'organization_default') {
        await setOrgMemberUsageLimit(organizationId, currentOwnerUserId, 'unlimited', undefined, tx)
        result.formerOwnerSetToNoLimit = true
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
    })

    logger.info('Transferred organization ownership', {
      organizationId,
      currentOwnerUserId,
      newOwnerUserId,
      workspacesReassigned: result.workspacesReassigned,
      billedAccountReassigned: result.billedAccountReassigned,
      overageMigrated: result.overageMigrated,
      billingBlockInherited: result.billingBlockInherited,
      newOwnerCreditLimitCleared: result.newOwnerCreditLimitCleared,
      formerOwnerSetToNoLimit: result.formerOwnerSetToNoLimit,
    })

    return { ...result, success: true }
  } catch (error) {
    logger.error('Failed to transfer organization ownership', {
      organizationId,
      currentOwnerUserId,
      newOwnerUserId,
      error,
    })

    return {
      ...result,
      success: false,
      error: getErrorMessage(error, 'Failed to transfer ownership'),
    }
  }
}

export async function isSoleOwnerOfPaidOrganization(userId: string): Promise<{
  isBlocker: boolean
  organizationId?: string
  organizationName?: string
  plan?: string | null
}> {
  const [ownerMembership] = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.role, 'owner')))
    .limit(1)

  if (!ownerMembership) {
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
 * Get user's current organization membership (if any).
 */
export async function getUserOrganization(
  userId: string,
  executor: DbOrTx = db
): Promise<{
  organizationId: string
  role: string
  memberId: string
  seatClass: MemberSeatClass
} | null> {
  const [memberRecord] = await executor
    .select({
      organizationId: member.organizationId,
      role: member.role,
      seatClass: member.seatClass,
      memberId: member.id,
    })
    .from(member)
    .where(eq(member.userId, userId))
    .limit(1)

  return memberRecord || null
}

export async function ensureUserInOrganization(
  params: AddMemberParams
): Promise<EnsureMemberResult> {
  const existingMembership = await getUserOrganization(params.userId)

  if (existingMembership?.organizationId === params.organizationId) {
    return {
      success: true,
      memberId: existingMembership.memberId,
      alreadyMember: true,
      billingActions: {
        proUsageSnapshotted: false,
        proCancelledAtPeriodEnd: false,
      },
    }
  }

  if (existingMembership) {
    return {
      success: false,
      alreadyMember: false,
      existingOrgId: existingMembership.organizationId,
      failureCode: 'already-in-other-organization',
      error:
        'User is already a member of another organization. Users can only belong to one organization at a time.',
      billingActions: {
        proUsageSnapshotted: false,
        proCancelledAtPeriodEnd: false,
      },
    }
  }

  const result = await addUserToOrganization(params)

  if (result.success) {
    // Invalidates the membership cache and clamps pre-join sessions to the
    // org policy — same treatment as invite acceptance. Best-effort.
    await applySessionPolicyToNewMember(params.userId, params.organizationId)
  }

  return {
    ...result,
    alreadyMember: false,
  }
}

/**
 * Add a user to an organization with full billing logic.
 *
 * Handles:
 * - Single organization constraint validation
 * - Seat availability validation
 * - Member record creation
 * - Pro usage snapshot when joining paid team
 * - Pro subscription cancellation at period end
 * - Usage limit sync
 */
async function addUserToOrganization(params: AddMemberParams): Promise<AddMemberResult> {
  const {
    userId,
    organizationId,
    role,
    skipBillingLogic = false,
    skipSeatValidation = false,
    organizationSubscriptionId,
    acceptingInvitationId,
  } = params

  const billingActions: AddMemberResult['billingActions'] = {
    proUsageSnapshotted: false,
    proCancelledAtPeriodEnd: false,
  }

  try {
    if (!skipSeatValidation) {
      const validation = await validateMembershipAddition(userId, organizationId, {
        acceptingInvitationId,
      })
      if (!validation.canAdd) {
        return {
          success: false,
          error: validation.reason,
          failureCode: validation.failureCode,
          billingActions,
        }
      }
    } else {
      const existingMemberships = await db
        .select({ organizationId: member.organizationId })
        .from(member)
        .where(eq(member.userId, userId))

      if (existingMemberships.length > 0) {
        const isAlreadyMemberOfThisOrg = existingMemberships.some(
          (m) => m.organizationId === organizationId
        )

        if (isAlreadyMemberOfThisOrg) {
          return {
            success: false,
            error: 'User is already a member of this organization',
            failureCode: 'already-member',
            billingActions,
          }
        }

        return {
          success: false,
          error:
            'User is already a member of another organization. Users can only belong to one organization at a time.',
          failureCode: 'already-in-other-organization',
          billingActions,
        }
      }
    }

    const added = await db.transaction((tx) =>
      ensureUserInOrganizationTx(tx, {
        userId,
        organizationId,
        role,
        skipBillingLogic,
        skipSeatValidation,
        organizationSubscriptionId,
        acceptingInvitationId,
      })
    )
    if (!added.success || !added.memberId || added.alreadyMember) {
      return {
        success: false,
        error: added.alreadyMember ? 'User is already a member of this organization' : added.error,
        failureCode: added.alreadyMember ? 'already-member' : added.failureCode,
        billingActions: added.billingActions,
      }
    }

    const memberId = added.memberId
    billingActions.proUsageSnapshotted = added.billingActions.proUsageSnapshotted
    billingActions.proCancelledAtPeriodEnd = added.billingActions.proCancelledAtPeriodEnd

    logger.info('Added user to organization', {
      userId,
      organizationId,
      role,
      memberId,
      billingActions,
    })

    return { success: true, memberId, billingActions }
  } catch (error) {
    logger.error('Failed to add user to organization', { userId, organizationId, error })
    return { success: false, error: 'Failed to add user to organization', billingActions }
  }
}

/**
 * Validate if a user can be added to an organization.
 * Checks single-org constraint and seat availability.
 */
async function validateMembershipAddition(
  userId: string,
  organizationId: string,
  options: { acceptingInvitationId?: string } = {}
): Promise<MembershipValidationResult> {
  const [userData] = await db.select({ id: user.id }).from(user).where(eq(user.id, userId)).limit(1)

  if (!userData) {
    return { canAdd: false, reason: 'User not found', failureCode: 'user-not-found' }
  }

  const [orgData] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)

  if (!orgData) {
    return {
      canAdd: false,
      reason: 'Organization not found',
      failureCode: 'organization-not-found',
    }
  }

  const existingMemberships = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))

  if (existingMemberships.length > 0) {
    const isAlreadyMemberOfThisOrg = existingMemberships.some(
      (m) => m.organizationId === organizationId
    )

    if (isAlreadyMemberOfThisOrg) {
      return {
        canAdd: false,
        reason: 'User is already a member of this organization',
        failureCode: 'already-member',
      }
    }

    return {
      canAdd: false,
      reason:
        'User is already a member of another organization. Users can only belong to one organization at a time.',
      failureCode: 'already-in-other-organization',
      existingOrgId: existingMemberships[0].organizationId,
    }
  }

  const seatValidation = await validateSeatAvailability(organizationId, 1, {
    excludePendingInvitationId: options.acceptingInvitationId,
  })
  if (!seatValidation.canInvite) {
    return {
      canAdd: false,
      reason: seatValidation.reason || 'No seats available',
      failureCode: 'no-seats-available',
      seatValidation: {
        currentSeats: seatValidation.currentSeats,
        maxSeats: seatValidation.maxSeats,
        availableSeats: seatValidation.availableSeats,
      },
    }
  }

  return {
    canAdd: true,
    seatValidation: {
      currentSeats: seatValidation.currentSeats,
      maxSeats: seatValidation.maxSeats,
      availableSeats: seatValidation.availableSeats,
    },
  }
}
