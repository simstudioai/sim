import { db } from '@sim/db'
import { member, permissions, workspace } from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { isOrgAdminRole, isSearchOnlySeat, type PermissionType } from './predicates'

export * from './predicates'

/**
 * The caller's workspace permission before the retired clamp, and whether the workspace is retired.
 *
 * Resolves under the governance inheritance model: the owners/admins of the organization that owns
 * the workspace are derived workspace admins, so this is the higher of any explicit grant and the
 * org-admin derivation. A Search-only member of that organization has no access, whatever grant
 * is left: writers never give them one, and this keeps a stray one from opening anything.
 *
 * The workspace owner is intentionally NOT a special case: every owner already holds an explicit
 * `admin` row in `permissions` (added at creation, verified across all production workspaces), so
 * the lookup below already grants them admin. `workspace.ownerId` is a lifecycle anchor, not a
 * permission input.
 */
export async function resolveEffectiveWorkspaceAccess(
  userId: string,
  workspaceId: string,
  workspaceOrganizationId: string | null,
  executor: Pick<typeof db, 'select'> = db,
  options?: { forUpdate?: boolean }
): Promise<{ permission: PermissionType | null; retired: boolean }> {
  /** Rides on whichever row answers, so the retired state costs no query of its own. */
  const retiredAt = sql<Date | null>`(SELECT ${workspace.retiredAt} FROM ${workspace} WHERE ${workspace.id} = ${workspaceId})`
  /** On the grant's row for the same reason, as an explicit admin skips the membership read. */
  const searchOnly = workspaceOrganizationId
    ? sql<boolean>`EXISTS (SELECT 1 FROM ${member} WHERE ${member.userId} = ${userId} AND ${member.organizationId} = ${workspaceOrganizationId} AND ${member.seatClass} = 'search')`
    : sql<boolean>`false`
  const permissionQuery = executor
    .select({ permissionType: permissions.permissionType, retiredAt, searchOnly })
    .from(permissions)
    .where(
      and(
        eq(permissions.userId, userId),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId)
      )
    )
  const [permissionRow] = options?.forUpdate
    ? await permissionQuery.for('update').limit(1)
    : await permissionQuery.limit(1)

  if (permissionRow?.searchOnly) return { permission: null, retired: false }

  const explicit = (permissionRow?.permissionType as PermissionType | undefined) ?? null

  if (workspaceOrganizationId && explicit !== 'admin') {
    const memberQuery = executor
      .select({ role: member.role, seatClass: member.seatClass, retiredAt })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, workspaceOrganizationId)))
    const [memberRow] = options?.forUpdate
      ? await memberQuery.for('update').limit(1)
      : await memberQuery.limit(1)
    if (isOrgAdminRole(memberRow?.role) && !isSearchOnlySeat(memberRow?.seatClass)) {
      return { permission: 'admin', retired: Boolean(memberRow?.retiredAt) }
    }
  }

  return { permission: explicit, retired: Boolean(permissionRow?.retiredAt) }
}

/**
 * The effective workspace permission: {@link resolveEffectiveWorkspaceAccess}, read-only in a
 * retired workspace for everyone, organization admins included. Organization admins transfer or
 * delete a retired workspace through organization operations, not workspace permissions.
 *
 * Single source of truth for workspace-permission resolution, shared by the Next app
 * (`getEffectiveWorkspacePermission`) and the realtime server (via the `/workflow` entry). Lives in
 * a package because `apps/realtime` needs it and packages may not import app code.
 */
export async function resolveEffectiveWorkspacePermission(
  userId: string,
  workspaceId: string,
  workspaceOrganizationId: string | null,
  executor: Pick<typeof db, 'select'> = db,
  options?: { forUpdate?: boolean }
): Promise<PermissionType | null> {
  const { permission, retired } = await resolveEffectiveWorkspaceAccess(
    userId,
    workspaceId,
    workspaceOrganizationId,
    executor,
    options
  )
  return retired && permission ? 'read' : permission
}
