import { db } from '@sim/db'
import { member } from '@sim/db/schema'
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
    this.name = 'OrganizationAdminRequiredError'
  }
}

interface OrganizationRoleReadOptions {
  executor?: DbOrTx
  /** Holds the membership row until commit, so a concurrent role change or removal waits. */
  lock?: 'update' | 'share'
}

/** The user's role in the organization, or `null` when they are not a member. */
export async function readOrganizationRole(
  userId: string,
  organizationId: string,
  options: OrganizationRoleReadOptions = {}
): Promise<OrganizationRole | null> {
  const query = (options.executor ?? db)
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
  const [membership] = options.lock ? await query.for(options.lock).limit(1) : await query.limit(1)
  const parsed = organizationRoleSchema.safeParse(membership?.role)
  return parsed.success ? parsed.data : null
}
