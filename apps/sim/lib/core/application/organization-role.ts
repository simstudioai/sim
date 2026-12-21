import { db } from '@sim/db'
import { member, type MemberSeatClass } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { type OrganizationRole, organizationRoleSchema } from '@/lib/api/contracts/primitives'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import type { DbOrTx } from '@/lib/db/types'

/**
 * The caller is not an owner or admin of the organization. Lives in this leaf, with
 * {@link readOrganizationRole}, so code the organization funnel imports can use both
 * without importing the funnel back.
 */
export class OrganizationAdminRequiredError extends ForbiddenOperationError {
  constructor() {
    super('ORGANIZATION_ADMIN_REQUIRED', 'Organization administrator access is required')
  }
}

interface OrganizationRoleReadOptions {
  executor?: DbOrTx
  /** Holds the membership row until commit, so a concurrent role change or removal waits. */
  lock?: 'update' | 'share'
}

/** The user's role and seat class in the organization, or `null` when they are not a member. */
export async function readOrganizationStanding(
  userId: string,
  organizationId: string,
  options: OrganizationRoleReadOptions = {}
): Promise<{ role: OrganizationRole; seatClass: MemberSeatClass } | null> {
  const query = (options.executor ?? db)
    .select({ role: member.role, seatClass: member.seatClass })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
  const [membership] = options.lock ? await query.for(options.lock).limit(1) : await query.limit(1)
  const parsed = organizationRoleSchema.safeParse(membership?.role)
  return membership && parsed.success
    ? { role: parsed.data, seatClass: membership.seatClass }
    : null
}

/** The role alone of {@link readOrganizationStanding}. */
export async function readOrganizationRole(
  userId: string,
  organizationId: string,
  options: OrganizationRoleReadOptions = {}
): Promise<OrganizationRole | null> {
  return (await readOrganizationStanding(userId, organizationId, options))?.role ?? null
}
