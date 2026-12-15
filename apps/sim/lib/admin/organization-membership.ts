import { db } from '@sim/db'
import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/identity-lock'
import { ensureUserInOrganizationTx } from '@/lib/billing/organizations/membership'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import type { PersonalOrganizationAuditActor } from '@/lib/organizations/lifecycle-audit'
import { acquirePersonalOrganizationWorkspaceLocksTx } from '@/lib/organizations/personal'
import {
  attachOwnedWorkspacesToOrganizationTx,
  joinAttachableWorkspaceIds,
  joinAttachSetUnchangedTx,
} from '@/lib/workspaces/organization-workspaces'

/**
 * The target's owned-workspace set changed between the advisory-lock capture
 * and the membership commit; the add is aborted so no workspace escapes the
 * sweep. Safe to retry immediately.
 */
export class WorkspaceSetChangedDuringAddError extends Error {
  constructor() {
    super('Owned workspaces changed while adding the member')
    this.name = 'WorkspaceSetChangedDuringAddError'
  }
}

/**
 * Adds a user to an organization for an Admin, moving the workspaces the user owns into it.
 * Membership and the workspace sweep commit or roll back together:
 * every workspace the new member owns follows them into the org
 * (collaborators stay external), and an attach failure aborts the whole
 * add instead of leaving a member whose workspaces escaped the sweep.
 * Lock order mirrors invitation acceptance: the personal organization's
 * workspace locks, then the swept workspaces' locks, then the organization
 * lock.
 */
export async function addOrganizationMemberAsAdmin({
  userId,
  organizationId,
  role,
  actor,
}: {
  userId: string
  organizationId: string
  role: Parameters<typeof ensureUserInOrganizationTx>[1]['role']
  actor: PersonalOrganizationAuditActor
}) {
  return db.transaction(async (tx) => {
    /**
     * The add retires their personal organization, so its workspace locks (the chat destination
     * the sweep leaves out included) come first, the order every join takes.
     */
    await acquirePersonalOrganizationWorkspaceLocksTx(tx, userId)
    /** The workspace that will hold their moved personal-organization chats stays out. */
    const ownedWorkspaceIds = await joinAttachableWorkspaceIds(tx, userId)
    if (ownedWorkspaceIds.length > 0) {
      await acquireInvitationMutationLocks(tx, {
        invitationIds: [],
        workspaceIds: ownedWorkspaceIds,
      })
    }

    // Decided under the organization lock a sponsorship issue also takes, so an issue in
    // flight (its row still incomplete) is seen here rather than after the add commits.
    await acquireOrganizationMutationLock(tx, organizationId)
    const organizationHasFixedSeats = isBillingEnabled
      ? (await getOrganizationBillingPolicy(tx, organizationId)).policy.seats !== 'on-demand'
      : false

    /**
     * Only Enterprise and a sponsorship have a seat cap to enforce. Team seats are elastic —
     * `reconcileOrganizationSeats` sets `subscription.seats` to exactly the
     * member count, so validating against it would compare N members to N
     * seats and reject every add. Invitation acceptance skips the check for
     * the same reason; this path must agree or the two disagree on whether a
     * Team org has room.
     */
    const membership = await ensureUserInOrganizationTx(tx, {
      userId,
      organizationId,
      role,
      actor,
      skipBillingLogic: !isBillingEnabled,
      skipSeatValidation: isBillingEnabled && !organizationHasFixedSeats,
    })
    if (!membership.success || !membership.memberId || membership.alreadyMember) {
      return {
        membership,
        attachedWorkspaceIds: [],
        usageLimitUserIds: [],
        skippedSplitProjectWorkspaceIds: [],
        organizationHasFixedSeats,
      }
    }

    /**
     * ensureUserInOrganizationTx holds the user's billing-identity lock,
     * which personal workspace creation also takes — so re-reading the
     * owned set here is race-free. A set that changed since the pre-lock
     * capture means a workspace escaped the advisory-lock plan: abort the
     * whole add (rolling back the membership) rather than committing a
     * member whose workspace dodged the sweep. The workspace the retirement moved the chats into,
     * possibly created by it, is neither compared nor attached.
     */
    const unchanged = await joinAttachSetUnchangedTx(tx, {
      userId,
      plannedWorkspaceIds: ownedWorkspaceIds,
      chatWorkspaceId: membership.retirement?.chatWorkspaceId ?? null,
    })
    if (!unchanged) throw new WorkspaceSetChangedDuringAddError()

    if (ownedWorkspaceIds.length === 0) {
      return {
        membership,
        attachedWorkspaceIds: [],
        usageLimitUserIds: [],
        skippedSplitProjectWorkspaceIds: [],
        organizationHasFixedSeats,
      }
    }
    const attach = await attachOwnedWorkspacesToOrganizationTx(tx, {
      ownerUserId: userId,
      organizationId,
      workspaceIds: ownedWorkspaceIds,
      externalMemberPolicy: 'external-all',
      ownerMatch: 'owner',
      includeArchived: true,
      /** A collaborator's fork sharing a Project must not refuse the add. */
      skipSplitProjects: true,
      actor,
    })
    return {
      membership,
      attachedWorkspaceIds: attach.attachedWorkspaceIds,
      usageLimitUserIds: attach.usageLimitUserIds,
      skippedSplitProjectWorkspaceIds: attach.skippedSplitProjectWorkspaceIds,
      organizationHasFixedSeats,
    }
  })
}
