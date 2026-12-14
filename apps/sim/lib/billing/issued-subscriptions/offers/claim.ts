import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import {
  foldedEmail,
  issuedSubscriptionOffer,
  member,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { sha256Hex } from '@sim/security/hash'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import type { AdminSubscriptionOffer } from '@/lib/api/contracts/v1/admin/subscription-offers'
import { CREDIT_MULTIPLIER } from '@/lib/billing/credits/conversion'
import {
  finishEnterpriseProvisioningIssue,
  startEnterpriseProvisioning,
} from '@/lib/billing/enterprise-provisioning'
import {
  assertInvitationEligibility,
  assertOwnedWorkspaceSelection,
  CLAIM_INVITEE_CONFLICT_REASON,
  getIssuanceSeatRequirement,
  InvitationEligibilityError,
  IssuedSubscriptionError,
  MAX_ISSUANCE_WORKSPACE_SELECTION,
} from '@/lib/billing/issued-subscriptions'
import {
  effectiveOfferStatus,
  readOfferActor,
  readOfferInvitations,
  type SubscriptionOfferRow,
  type SubscriptionOfferStatus,
  toSubscriptionOfferView,
} from '@/lib/billing/issued-subscriptions/offers/issue'
import {
  ensureLegacyOwnerClaimOffer,
  lockLegacyOwnerClaimState,
} from '@/lib/billing/issued-subscriptions/offers/legacy-claim-state'
import {
  readSubscriptionOfferSetup,
  type SubscriptionOfferSetup,
} from '@/lib/billing/issued-subscriptions/offers/setup'
import {
  acquireOrganizationMutationLock,
  acquireUserBillingIdentityLock,
} from '@/lib/billing/organizations/identity-lock'
import { isSponsorshipIssueEnabled } from '@/lib/billing/sponsorships/stripe-terms'
import {
  recordSponsoredTeamIssued,
  sponsoredTeamTier,
  startSponsoredTeamIssue,
} from '@/lib/billing/sponsorships/team-issue'
import type { DbTransaction } from '@/lib/db/types'
import { MAX_INVITE_WORKSPACES } from '@/lib/invitations/limits'
import {
  acquirePersonalOrganizationWorkspaceLocksTx,
  getPersonalOrganizationId,
} from '@/lib/organizations/personal'
import {
  createDefaultPersonalWorkspaceInTransaction,
  emitWorkspaceCreatedPlatformEvent,
} from '@/lib/workspaces/create'
import { ownedAttachableWorkspacesWhere } from '@/lib/workspaces/organization-workspaces'

const logger = createLogger('SubscriptionOfferClaim')

const DAY_MS = 24 * 60 * 60 * 1000
const CREDITS_PER_CENT = CREDIT_MULTIPLIER / 100

/** The signed-in user's email is not the address the offer was sent to. */
export class SubscriptionOfferEmailMismatchError extends Error {
  constructor() {
    super('This offer was sent to a different email address')
    this.name = 'SubscriptionOfferEmailMismatchError'
  }
}

/** Who is claiming: the signed-in user and, from the email link, the claim token. */
export interface SubscriptionOfferClaimant {
  offerId: string
  /** From the email link. Without one, the claimant's verified email stands in (the banner path). */
  token: string | null
  userId: string
  userEmail: string
  userName: string | null | undefined
}

export interface SubscriptionOfferDetails {
  id: string
  kind: 'sponsored' | 'paid'
  plan: 'pro_for_teams' | 'max_for_teams' | 'enterprise'
  recipientEmail: string
  organizationName: string | null
  seats: number
  endsAt: string | null
  invoiceAmountUsd: number | null
  billingInterval: 'month' | 'year' | null
  invitationCount: number
  status: SubscriptionOfferStatus
  claimExpiresAt: string
  organizationId: string | null
  /** The claimant's personal workspaces they may bring, all preselected; null once not open. */
  workspaces: Array<{ id: string; name: string; archived: boolean }> | null
  acceptanceReview: {
    canAccept: boolean
    reason: string | null
    /** Seats needed if every listed workspace comes along. */
    requiredSeats: number | null
  } | null
  /** Once the claimant has claimed it, how far the plan and workspace moves have got. */
  setup: SubscriptionOfferSetup | null
}

export type AcceptSubscriptionOfferFailure =
  | 'not-found'
  | 'invalid-token'
  | 'expired'
  | 'revoked'
  | 'already-claimed'
  | 'email-mismatch'
  | 'already-in-organization'
  | 'invalid-workspace-selection'
  | 'workspace-invitation-limit'
  | 'insufficient-seats'
  | 'setup-blocked'
  | 'unavailable'
  | 'server-error'

export type AcceptSubscriptionOfferResult =
  | { success: true; offer: AdminSubscriptionOffer }
  | { success: false; kind: AcceptSubscriptionOfferFailure; message?: string }

type Failure = Extract<AcceptSubscriptionOfferResult, { success: false }>

function failure(kind: AcceptSubscriptionOfferFailure, message?: string): Failure {
  return { success: false, kind, ...(message ? { message } : {}) }
}

function tokenMatches(row: SubscriptionOfferRow, token: string): boolean {
  return safeCompare(sha256Hex(token), row.tokenHash)
}

/**
 * Whether the claimant proved they own the offer's inbox: by the link's token, or, without one, by
 * an account whose email is verified and is the offer's address.
 */
async function claimantProvesInbox(
  executor: Pick<typeof db, 'select'>,
  row: SubscriptionOfferRow,
  claimant: Pick<SubscriptionOfferClaimant, 'token' | 'userId'>
): Promise<boolean> {
  if (claimant.token !== null) return tokenMatches(row, claimant.token)
  const [verified] = await executor
    .select({ id: user.id })
    .from(user)
    .where(
      and(
        eq(user.id, claimant.userId),
        eq(user.emailVerified, true),
        eq(foldedEmail(user.email), row.recipientEmail)
      )
    )
    .limit(1)
  return Boolean(verified)
}

/** An offer's status as the claimant sees it: a sponsorship within a day of its end has expired. */
function claimableStatus(row: SubscriptionOfferRow, now: Date): SubscriptionOfferStatus {
  const status = effectiveOfferStatus(row, now)
  if (status === 'open' && row.endsAt && row.endsAt.getTime() - now.getTime() < DAY_MS) {
    return 'expired'
  }
  return status
}

async function listClaimantWorkspaces(userId: string) {
  const rows = await db
    .select({ id: workspace.id, name: workspace.name, archivedAt: workspace.archivedAt })
    .from(workspace)
    .where(ownedAttachableWorkspacesWhere({ userId, includeArchived: true }))
    .orderBy(workspace.name, workspace.id)
    .limit(MAX_ISSUANCE_WORKSPACE_SELECTION + 1)
  return rows.map((row) => ({ id: row.id, name: row.name, archived: row.archivedAt !== null }))
}

const INVITE_WORKSPACE_LIMIT_REASON = `This offer invites teammates, which works with at most ${MAX_INVITE_WORKSPACES} workspaces. Bring fewer workspaces.`

/** Whether bringing `workspaceCount` workspaces (one is created when none) exceeds the invite limit. */
function exceedsInviteWorkspaceLimit(invitationCount: number, workspaceCount: number): boolean {
  return invitationCount > 0 && Math.max(1, workspaceCount) > MAX_INVITE_WORKSPACES
}

/** A refusal as the claimant may see it: never the invitees an eligibility error names. */
function claimantReason(error: IssuedSubscriptionError): string {
  return error instanceof InvitationEligibilityError ? CLAIM_INVITEE_CONFLICT_REASON : error.message
}

async function reviewAcceptance(
  row: SubscriptionOfferRow,
  userId: string,
  workspaceIds: string[]
): Promise<NonNullable<SubscriptionOfferDetails['acceptanceReview']>> {
  if (workspaceIds.length > MAX_ISSUANCE_WORKSPACE_SELECTION) {
    return {
      canAccept: true,
      reason: `You have more than ${MAX_ISSUANCE_WORKSPACE_SELECTION.toLocaleString()} personal workspaces. Choose which to bring.`,
      requiredSeats: null,
    }
  }
  const [membership] = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, userId), eq(organization.kind, 'team')))
    .limit(1)
  if (membership) {
    return {
      canAccept: false,
      reason:
        'This account already belongs to an organization. Leave it, or ask the Sim team to send the offer to another address.',
      requiredSeats: null,
    }
  }
  const invitations = readOfferInvitations(row)
  if (exceedsInviteWorkspaceLimit(invitations.length, workspaceIds.length)) {
    return { canAccept: true, reason: INVITE_WORKSPACE_LIMIT_REASON, requiredSeats: null }
  }
  const invitationEmails = invitations.map((invitation) => invitation.email)
  const seatRequirement = await getIssuanceSeatRequirement({
    executor: db,
    organizationId: null,
    workspaceIds,
    invitationEmails,
    existingSeatEmails: [row.recipientEmail],
  })
  try {
    await assertInvitationEligibility({ executor: db, organizationId: null, invitationEmails })
  } catch (error) {
    if (!(error instanceof IssuedSubscriptionError)) throw error
    return {
      canAccept: false,
      reason: claimantReason(error),
      requiredSeats: seatRequirement.requiredSeats,
    }
  }
  return {
    canAccept: true,
    reason:
      row.seats >= seatRequirement.requiredSeats
        ? null
        : `Bringing every workspace needs ${seatRequirement.requiredSeats} seats, and this plan has ${row.seats}. Bring fewer workspaces, or ask the Sim team for more seats.`,
    requiredSeats: seatRequirement.requiredSeats,
  }
}

/**
 * The claim page's view of an offer, for its recipient. Returns null when the offer does not
 * exist or the claimant cannot prove the inbox, so a guessed id reveals nothing. Throws
 * {@link SubscriptionOfferEmailMismatchError} when a valid link is opened by another account.
 */
export async function getSubscriptionOfferDetails(
  claimant: Omit<SubscriptionOfferClaimant, 'userName'>
): Promise<SubscriptionOfferDetails | null> {
  const readOffer = async () =>
    (
      await db
        .select()
        .from(issuedSubscriptionOffer)
        .where(eq(issuedSubscriptionOffer.id, claimant.offerId))
        .limit(1)
    )[0]
  let row = await readOffer()
  if (!row) {
    // An owner claim the backfill has not reached yet still opens. Remove in SIM-941.
    await ensureLegacyOwnerClaimOffer(claimant.offerId)
    row = await readOffer()
  }
  if (!row) return null
  if (normalizeEmail(claimant.userEmail) !== row.recipientEmail) {
    if (claimant.token !== null && tokenMatches(row, claimant.token)) {
      throw new SubscriptionOfferEmailMismatchError()
    }
    return null
  }
  if (!(await claimantProvesInbox(db, row, claimant))) return null

  const now = new Date()
  const status = claimableStatus(row, now)
  const workspaces = status === 'open' ? await listClaimantWorkspaces(claimant.userId) : null
  const acceptanceReview = workspaces
    ? await reviewAcceptance(
        row,
        claimant.userId,
        workspaces.map((entry) => entry.id)
      )
    : null
  const setup =
    status === 'claimed' &&
    row.claimantUserId === claimant.userId &&
    row.issueOperationId &&
    row.organizationId
      ? await readSubscriptionOfferSetup(row.issueOperationId, row.organizationId)
      : null
  return {
    id: row.id,
    kind: row.kind,
    plan: row.plan,
    recipientEmail: row.recipientEmail,
    organizationName: row.organizationName,
    seats: row.seats,
    endsAt: row.endsAt?.toISOString() ?? null,
    invoiceAmountUsd: row.invoiceAmountCents === null ? null : row.invoiceAmountCents / 100,
    billingInterval: row.billingInterval,
    invitationCount: readOfferInvitations(row).length,
    status,
    claimExpiresAt: row.claimExpiresAt.toISOString(),
    organizationId: row.organizationId,
    workspaces: workspaces?.slice(0, MAX_ISSUANCE_WORKSPACE_SELECTION) ?? null,
    acceptanceReview,
    setup,
  }
}

function defaultOrganizationName(row: SubscriptionOfferRow, userName: string | null | undefined) {
  if (row.organizationName) return row.organizationName
  const owner = userName?.trim() || row.recipientEmail.split('@')[0] || 'My'
  return `${owner}'s organization`.slice(0, 120)
}

/** A sponsored Enterprise offer has no price; its contract amount is its allowance, in whole cents. */
function sponsoredEnterpriseInvoiceAmountUsd(usageLimitCredits: number): number {
  return Math.max(1, Math.ceil(usageLimitCredits / CREDITS_PER_CENT)) / 100
}

type IssueStart =
  | {
      kind: 'team'
      result: Awaited<ReturnType<typeof startSponsoredTeamIssue>>
    }
  | {
      kind: 'enterprise'
      result: Awaited<ReturnType<typeof startEnterpriseProvisioning>>
    }

/** The admin who issued the offer, as the issue operations record who requested them. */
function offerRequestedBy(row: SubscriptionOfferRow) {
  const actor = readOfferActor(row)
  return {
    requestedByEmail: actor.email ?? 'admin-api',
    requestedByUserId: actor.id,
    requestedByName: actor.name,
  }
}

/** Starts the issue operation the offer's kind calls for, inside the claim's transaction. */
async function startOfferIssue(
  tx: DbTransaction,
  row: SubscriptionOfferRow,
  claimant: SubscriptionOfferClaimant,
  workspaceIds: string[],
  acceptedAt: Date
): Promise<IssueStart> {
  const requestedBy = offerRequestedBy(row)
  const common = {
    ownerUserId: claimant.userId,
    organizationName: defaultOrganizationName(row, claimant.userName),
    seats: row.seats,
    workspaceIds,
    invitations: readOfferInvitations(row),
    membershipSnapshot: null,
    /** The claim, not the issuing admin, is what converts the claimant's personal organization. */
    organizationActor: { type: 'user' as const, userId: claimant.userId },
    ...requestedBy,
  }
  if (row.plan !== 'enterprise') {
    if (!row.endsAt) throw new Error(`Sponsored offer ${row.id} has no end date`)
    const result = await startSponsoredTeamIssue(tx, {
      ...common,
      tier: sponsoredTeamTier(row.plan),
      endsAt: row.endsAt.toISOString(),
    })
    return { kind: 'team', result }
  }

  const enterpriseLimits = {
    ...(row.concurrencyLimit !== null ? { concurrencyLimit: row.concurrencyLimit } : {}),
    ...(row.workflowExecutionTimeoutSeconds !== null
      ? { workflowExecutionTimeoutSeconds: row.workflowExecutionTimeoutSeconds }
      : {}),
    ...(row.usageLimitCredits !== null ? { usageLimitCredits: row.usageLimitCredits } : {}),
  }
  const reportingPeriodAnchorDate = acceptedAt.toISOString().slice(0, 10)
  if (row.kind === 'sponsored') {
    if (!row.endsAt || row.usageLimitCredits === null) {
      throw new Error(`Sponsored Enterprise offer ${row.id} is missing its end or allowance`)
    }
    const result = await startEnterpriseProvisioning(tx, {
      ...common,
      ...enterpriseLimits,
      invoiceAmountUsd: sponsoredEnterpriseInvoiceAmountUsd(row.usageLimitCredits),
      billingInterval: 'month',
      reportingPeriodAnchorDate,
      sponsorshipEndsAt: row.endsAt.toISOString(),
    })
    return { kind: 'enterprise', result }
  }

  if (row.invoiceAmountCents === null || row.billingInterval === null) {
    throw new Error(`Paid offer ${row.id} is missing its contract terms`)
  }
  const result = await startEnterpriseProvisioning(tx, {
    ...common,
    ...enterpriseLimits,
    invoiceAmountUsd: row.invoiceAmountCents / 100,
    billingInterval: row.billingInterval,
    reportingPeriodAnchorDate,
    pausePaymentCollection: row.pausePaymentCollection ?? false,
  })
  return { kind: 'enterprise', result }
}

/**
 * Accepts an offer for its recipient: locks the offer, re-checks it, creates the organization
 * under the claimant's identity lock, starts the issue operation for the offer's kind, and marks
 * the offer claimed, all in one transaction. A refusal leaves the offer open. Accepting an offer
 * the same user already claimed returns it again.
 */
export async function acceptSubscriptionOffer(
  claimant: SubscriptionOfferClaimant & { workspaceIds: string[] }
): Promise<AcceptSubscriptionOfferResult> {
  const workspaceIds = [...new Set(claimant.workspaceIds)].sort()
  try {
    // An owner-claim link the old release emailed opens its copied offer. Remove in SIM-941.
    await ensureLegacyOwnerClaimOffer(claimant.offerId)
    const outcome = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(issuedSubscriptionOffer)
        .where(eq(issuedSubscriptionOffer.id, claimant.offerId))
        .for('update')
        .limit(1)
      if (!row) return failure('not-found')
      if (!(await claimantProvesInbox(tx, row, claimant))) return failure('invalid-token')
      if (normalizeEmail(claimant.userEmail) !== row.recipientEmail) {
        return failure('email-mismatch')
      }

      const now = new Date()
      const status = claimableStatus(row, now)
      if (status === 'claimed') {
        return row.claimantUserId === claimant.userId
          ? { success: true as const, row, issue: null, createdWorkspace: null }
          : failure('already-claimed')
      }
      if (status === 'revoked') return failure('revoked')
      if (status === 'expired') return failure('expired')
      // A sponsored offer issues a sponsorship, which the deployment may not allow yet; the offer
      // stays open for when it does. Remove in SIM-941.
      if (row.kind === 'sponsored' && !(await isSponsorshipIssueEnabled())) {
        return failure('unavailable')
      }
      if (row.kind === 'paid') {
        // Until the old release drains, it can still revoke or accept the claim this was copied
        // from. Remove in SIM-941.
        const legacy = await lockLegacyOwnerClaimState(tx, row.id)
        if (legacy === 'accepted') return failure('already-claimed')
        if (legacy === 'revoked') {
          await tx
            .update(issuedSubscriptionOffer)
            .set({ status: 'revoked', revokedAt: now, updatedAt: now })
            .where(eq(issuedSubscriptionOffer.id, row.id))
          return failure('revoked')
        }
      }

      /**
       * The personal organization the issue converts, its workspaces first, is locked before the
       * claimant's identity, as everywhere else.
       */
      await acquirePersonalOrganizationWorkspaceLocksTx(tx, claimant.userId)
      const personalOrganizationId = await getPersonalOrganizationId(claimant.userId, tx)
      if (personalOrganizationId) await acquireOrganizationMutationLock(tx, personalOrganizationId)
      await acquireUserBillingIdentityLock(tx, claimant.userId)
      const [membership] = await tx
        .select({ organizationId: member.organizationId })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .where(and(eq(member.userId, claimant.userId), eq(organization.kind, 'team')))
        .limit(1)
      if (membership) return failure('already-in-organization')

      if (workspaceIds.length > MAX_ISSUANCE_WORKSPACE_SELECTION) {
        return failure(
          'invalid-workspace-selection',
          `Choose at most ${MAX_ISSUANCE_WORKSPACE_SELECTION.toLocaleString()} workspaces`
        )
      }
      try {
        await assertOwnedWorkspaceSelection({
          executor: tx,
          ownerUserId: claimant.userId,
          workspaceIds,
        })
      } catch (error) {
        if (!(error instanceof IssuedSubscriptionError)) throw error
        return failure('invalid-workspace-selection', error.message)
      }
      const invitations = readOfferInvitations(row)
      if (exceedsInviteWorkspaceLimit(invitations.length, workspaceIds.length)) {
        return failure('workspace-invitation-limit', INVITE_WORKSPACE_LIMIT_REASON)
      }
      const seatRequirement = await getIssuanceSeatRequirement({
        executor: tx,
        organizationId: null,
        workspaceIds,
        invitationEmails: invitations.map((invitation) => invitation.email),
        existingSeatEmails: [row.recipientEmail],
      })
      if (row.seats < seatRequirement.requiredSeats) {
        return failure(
          'insufficient-seats',
          `The workspaces you chose need ${seatRequirement.requiredSeats} seats, and this plan has ${row.seats}. Bring fewer workspaces, or ask the Sim team for more seats.`
        )
      }

      const [verifiedOwner] = await tx
        .update(user)
        .set({ emailVerified: true, updatedAt: now })
        .where(and(eq(user.id, claimant.userId), eq(foldedEmail(user.email), row.recipientEmail)))
        .returning({ id: user.id })
      if (!verifiedOwner) return failure('email-mismatch')

      let selectedWorkspaceIds = workspaceIds
      let createdWorkspace: { id: string; name: string } | null = null
      if (selectedWorkspaceIds.length === 0) {
        const created = await createDefaultPersonalWorkspaceInTransaction(tx, {
          userId: claimant.userId,
          userName: claimant.userName,
          personalOrganizationId,
        })
        createdWorkspace = { id: created.id, name: created.name }
        selectedWorkspaceIds = [created.id]
      }

      const issue = await startOfferIssue(tx, row, claimant, selectedWorkspaceIds, now)
      const [claimed] = await tx
        .update(issuedSubscriptionOffer)
        .set({
          status: 'claimed',
          organizationId: issue.result.organizationId,
          claimantUserId: claimant.userId,
          issueOperationId: issue.result.operationId,
          claimedAt: now,
          updatedAt: now,
        })
        .where(
          and(eq(issuedSubscriptionOffer.id, row.id), eq(issuedSubscriptionOffer.status, 'open'))
        )
        .returning()
      if (!claimed) throw new Error(`Subscription offer ${row.id} left the open state mid-claim`)
      return { success: true as const, row: claimed, issue, createdWorkspace }
    })

    if (!outcome.success) {
      logger.info('Subscription offer claim refused', {
        offerId: claimant.offerId,
        reason: outcome.kind,
      })
      return outcome
    }
    if (outcome.issue)
      await finishOfferClaim(outcome.row, claimant, outcome.issue, outcome.createdWorkspace)
    return { success: true, offer: toSubscriptionOfferView(outcome.row) }
  } catch (error) {
    if (error instanceof IssuedSubscriptionError) {
      logger.info('Subscription offer claim blocked', {
        offerId: claimant.offerId,
        reason: error.message,
      })
      return failure('setup-blocked', claimantReason(error))
    }
    logger.error('Failed to claim subscription offer', { offerId: claimant.offerId, error })
    return failure('server-error', 'Failed to claim the offer')
  }
}

/** Audits a committed claim. The claim already stands, so a failure here is only logged. */
async function finishOfferClaim(
  row: SubscriptionOfferRow,
  claimant: SubscriptionOfferClaimant,
  issue: IssueStart,
  createdWorkspace: { id: string; name: string } | null
): Promise<void> {
  try {
    if (createdWorkspace) {
      emitWorkspaceCreatedPlatformEvent({
        workspaceId: createdWorkspace.id,
        userId: claimant.userId,
        name: createdWorkspace.name,
      })
    }
    const requestedBy = offerRequestedBy(row)
    if (issue.kind === 'team') recordSponsoredTeamIssued(requestedBy, issue.result)
    else await finishEnterpriseProvisioningIssue(requestedBy, issue.result)
    await recordAuditOnce(`${row.id}:claimed`, {
      actorId: claimant.userId,
      actorName: claimant.userName ?? undefined,
      actorEmail: claimant.userEmail,
      action: AuditAction.ORGANIZATION_CREATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: issue.result.organizationId,
      description: `Claimed the ${row.plan} offer for ${row.organizationName ?? 'a new organization'}`,
      metadata: {
        offerId: row.id,
        kind: row.kind,
        plan: row.plan,
        organizationId: issue.result.organizationId,
        issueOperationId: issue.result.operationId,
        workspaceCount: issue.result.workspaceCount,
        createdDefaultWorkspaceId: createdWorkspace?.id ?? null,
      },
    })
  } catch (error) {
    logger.error('Failed to record a committed subscription offer claim', {
      offerId: row.id,
      error,
    })
  }
}
