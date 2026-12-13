import { db } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { slugify } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import { acquireUserBillingIdentityLock } from '@/lib/billing/organizations/identity-lock'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import type { DbTransaction } from '@/lib/db/types'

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

/** The owner's membership before the issue transaction, used only to choose its lock order. */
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
    .where(eq(member.userId, ownerUserId))
    .limit(1)
  return snapshot ?? null
}

/**
 * The organization an issued subscription belongs to: the one the owner already owns, locked, or
 * a new one the owner owns, created inside `tx`. A user who is a member but not the owner of an
 * organization cannot be issued one, and a user with no organization needs `organizationName`.
 */
export async function resolveOwnerOrganizationTx(
  tx: DbTransaction,
  {
    ownerUserId,
    organizationName,
    membershipSnapshot,
  }: {
    ownerUserId: string
    organizationName: string | undefined
    membershipSnapshot: OwnerMembershipSnapshot | null
  }
): Promise<{ organizationId: string; created: boolean }> {
  let organizationId: string
  let organizationToCreate: { id: string; name: string } | null = null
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
    await acquireUserBillingIdentityLock(tx, ownerUserId)
    const [currentMembership] = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, ownerUserId))
      .limit(1)
    if (currentMembership) {
      throw new IssuedSubscriptionError(
        'The selected user joined an organization while issuance was starting; retry the request'
      )
    }
    if (!organizationName) {
      throw new IssuedSubscriptionError(
        'Organization name is required when the owner has no organization'
      )
    }
    organizationId = `org_${generateId()}`
    organizationToCreate = { id: organizationId, name: organizationName }
  }

  const [owner] = await tx
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, ownerUserId))
    .limit(1)
  if (!owner) throw new IssuedSubscriptionError('Owner user not found')

  if (organizationToCreate) {
    const now = new Date()
    const slugBase = slugify(organizationToCreate.name).slice(0, 80)
    await tx.insert(organization).values({
      id: organizationToCreate.id,
      name: organizationToCreate.name,
      slug: `${slugBase || 'organization'}-${organizationToCreate.id.slice(-8)}`,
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
