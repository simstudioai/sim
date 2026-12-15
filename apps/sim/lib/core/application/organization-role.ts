import { db } from '@sim/db'
import { member } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { and, eq } from 'drizzle-orm'
import { type OrganizationRole, organizationRoleSchema } from '@/lib/api/contracts/primitives'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import type { DbOrTx } from '@/lib/db/types'

/**
 * A leaf both authorization funnels read an organization role through: the
 * organization funnel imports the workspace one, so the workspace funnel cannot
 * import it back.
 */

export class OrganizationAdminRequiredError extends ForbiddenOperationError {
  constructor() {
    super('ORGANIZATION_ADMIN_REQUIRED', 'Organization administrator access is required')
    this.name = 'OrganizationAdminRequiredError'
  }
}

export interface OrganizationRoleReadOptions {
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

/** Refuses unless the user is an owner or admin of the organization; `null` names none. */
export async function requireOrganizationAdminRole(
  userId: string,
  organizationId: string | null,
  options: OrganizationRoleReadOptions = {}
): Promise<void> {
  const role = organizationId ? await readOrganizationRole(userId, organizationId, options) : null
  if (!isOrgAdminRole(role)) throw new OrganizationAdminRequiredError()
}
