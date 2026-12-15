import { user } from '@sim/db/schema'
import { slugify } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import {
  createOrganizationWithOwnerTx,
  OrganizationOwnerAlreadyInTeamError,
} from '@/lib/billing/organizations/create-organization'
import {
  acquireOrganizationMutationLock,
  acquireUserBillingIdentityLock,
} from '@/lib/billing/organizations/identity-lock'
import type { DbTransaction } from '@/lib/db/types'
import type { PersonalOrganizationAuditActor } from '@/lib/organizations/lifecycle-audit'
import { getUserOrganization, getUserTeamMembership } from '@/lib/organizations/membership-read'

/**
 * A request an admin can correct: the owner, organization or terms are not valid for issuing.
 * Admin routes present it as a 400; anything else is a server failure.
 */
export class IssuedSubscriptionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IssuedSubscriptionError'
  }
}

/** The owner's team membership before the issue transaction, used only to choose its lock order. */
export interface OwnerMembershipSnapshot {
  role: string
  organizationId: string
}

/**
 * Reads the owner's membership without a transaction or row lock, so the issue transaction can
 * take the canonical organization → user-billing-identity lock order and then read it again.
 */
export async function readOwnerMembershipSnapshot(
  ownerUserId: string
): Promise<OwnerMembershipSnapshot | null> {
  const membership = await getUserTeamMembership(ownerUserId)
  return membership ? { role: membership.role, organizationId: membership.organizationId } : null
}

/**
 * Who an admin's issue records as converting the owner's personal organization: the admin who
 * issued it, or the Admin API when the request names no admin user. An offer's claim records the
 * claimant instead, since their claim is what converts it.
 */
export function issuingAdminActor(input: {
  requestedByUserId: string | null
  requestedByName?: string
}): PersonalOrganizationAuditActor {
  return input.requestedByUserId
    ? { type: 'user', userId: input.requestedByUserId }
    : { type: 'system', name: input.requestedByName ?? 'Admin Panel' }
}

function issuedOrganizationSlug(name: string, organizationId: string): string {
  const slugBase = slugify(name).slice(0, 80)
  return `${slugBase || 'organization'}-${organizationId.slice(-8)}`
}

/**
 * The organization an issued subscription belongs to: the team the owner already owns, locked, or
 * a new one the owner owns, created inside `tx` by {@link createOrganizationWithOwnerTx}. An
 * owner's personal organization becomes that team in place, keeping its id; its workspaces return
 * to the organization-less personal state, and the issue attaches the selected ones exactly as it
 * attaches an owner's personal workspaces. A user who is a member but not the owner of a team
 * cannot be issued one, and a user with no team needs `organizationName`.
 */
export async function resolveOwnerOrganizationTx(
  tx: DbTransaction,
  {
    ownerUserId,
    organizationName,
    membershipSnapshot,
    actor,
  }: {
    ownerUserId: string
    organizationName: string | undefined
    membershipSnapshot: OwnerMembershipSnapshot | null
    actor: PersonalOrganizationAuditActor
  }
): Promise<{ organizationId: string; created: boolean }> {
  if (membershipSnapshot) {
    if (membershipSnapshot.role !== 'owner') {
      throw new IssuedSubscriptionError(
        'The selected user is a member, but not the owner, of an organization'
      )
    }
    const { organizationId } = membershipSnapshot
    await acquireOrganizationMutationLock(tx, organizationId)
    await acquireUserBillingIdentityLock(tx, ownerUserId)
    const currentMembership = await getUserOrganization(ownerUserId, tx)
    if (
      currentMembership?.organizationId !== organizationId ||
      currentMembership.role !== 'owner'
    ) {
      throw new IssuedSubscriptionError('The selected user no longer owns this organization')
    }
    return { organizationId, created: false }
  }

  if (!organizationName) {
    throw new IssuedSubscriptionError(
      'Organization name is required when the owner has no organization'
    )
  }
  const [owner] = await tx
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, ownerUserId))
    .limit(1)
  if (!owner) throw new IssuedSubscriptionError('Owner user not found')

  try {
    const { organizationId } = await createOrganizationWithOwnerTx(tx, {
      ownerUserId,
      name: organizationName,
      slug: (id) => issuedOrganizationSlug(organizationName, id),
      actor,
    })
    return { organizationId, created: true }
  } catch (error) {
    if (error instanceof OrganizationOwnerAlreadyInTeamError) {
      throw new IssuedSubscriptionError(
        "The selected user's organization changed while issuance was starting; retry the request"
      )
    }
    throw error
  }
}
