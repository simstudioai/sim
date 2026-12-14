import { db } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { slugify } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import { acquireUserBillingIdentityLock } from '@/lib/billing/organizations/identity-lock'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import type { DbTransaction } from '@/lib/db/types'
import type { PersonalOrganizationAuditActor } from '@/lib/organizations/lifecycle-audit'
import {
  acquirePersonalOrganizationWorkspaceLocksTx,
  convertPersonalOrganizationToTeamTx,
  getPersonalOrganizationId,
} from '@/lib/organizations/personal'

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
  const [snapshot] = await db
    .select({ role: member.role, organizationId: member.organizationId })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, ownerUserId), eq(organization.kind, 'team')))
    .limit(1)
  return snapshot ?? null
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
 * a new one the owner owns, created inside `tx`. An owner's personal organization becomes that team
 * in place, keeping its id. A user who is a member but not the owner of a team cannot be issued
 * one, and a user with no team needs `organizationName`.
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
  let organizationId: string
  let organizationToCreate: { id: string; name: string; convert: boolean } | null = null
  if (membershipSnapshot) {
    if (membershipSnapshot.role !== 'owner') {
      throw new IssuedSubscriptionError(
        'The selected user is a member, but not the owner, of an organization'
      )
    }
    organizationId = membershipSnapshot.organizationId
    await acquireOrganizationMutationLock(tx, organizationId)
    await acquireUserBillingIdentityLock(tx, ownerUserId)
    const [currentMembership] = await tx
      .select({ role: member.role, organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, ownerUserId))
      .limit(1)
    if (
      currentMembership?.organizationId !== organizationId ||
      currentMembership.role !== 'owner'
    ) {
      throw new IssuedSubscriptionError('The selected user no longer owns this organization')
    }
  } else {
    /**
     * The personal organization this converts, its workspaces first, is locked before the owner's
     * identity, as createOrganizationWithOwnerTx does.
     */
    await acquirePersonalOrganizationWorkspaceLocksTx(tx, ownerUserId)
    const personalOrganizationId = await getPersonalOrganizationId(ownerUserId, tx)
    if (personalOrganizationId) await acquireOrganizationMutationLock(tx, personalOrganizationId)
    await acquireUserBillingIdentityLock(tx, ownerUserId)
    const [currentMembership] = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, ownerUserId))
      .limit(1)
    if ((currentMembership?.organizationId ?? null) !== personalOrganizationId) {
      throw new IssuedSubscriptionError(
        'The selected user joined an organization while issuance was starting; retry the request'
      )
    }
    if (!organizationName) {
      throw new IssuedSubscriptionError(
        'Organization name is required when the owner has no organization'
      )
    }
    organizationId = personalOrganizationId ?? `org_${generateId()}`
    organizationToCreate = {
      id: organizationId,
      name: organizationName,
      convert: personalOrganizationId !== null,
    }
  }

  const [owner] = await tx
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, ownerUserId))
    .limit(1)
  if (!owner) throw new IssuedSubscriptionError('Owner user not found')

  if (organizationToCreate?.convert) {
    /**
     * Its workspaces return to the organization-less personal state; the issue attaches the
     * selected ones exactly as it attaches an owner's personal workspaces, and the rest stay
     * personal.
     */
    const converted = await convertPersonalOrganizationToTeamTx(tx, {
      userId: ownerUserId,
      name: organizationToCreate.name,
      slug: issuedOrganizationSlug(organizationToCreate.name, organizationToCreate.id),
      metadata: {},
      actor,
    })
    if (converted?.organizationId !== organizationToCreate.id) {
      throw new IssuedSubscriptionError(
        "The selected user's personal organization changed while issuance was starting; retry the request"
      )
    }
  } else if (organizationToCreate) {
    const now = new Date()
    await tx.insert(organization).values({
      id: organizationToCreate.id,
      name: organizationToCreate.name,
      slug: issuedOrganizationSlug(organizationToCreate.name, organizationToCreate.id),
      createdAt: now,
      updatedAt: now,
    })
    await tx.insert(member).values({
      id: generateId(),
      userId: ownerUserId,
      organizationId,
      role: 'owner',
      createdAt: now,
    })
  }

  return { organizationId, created: organizationToCreate !== null }
}
