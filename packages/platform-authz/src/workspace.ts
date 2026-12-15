import { db } from '@sim/db'
import { member, permissions, workspace } from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { isOrgAdminRole, type PermissionType } from './predicates'

export * from './predicates'

/**
 * The caller's workspace permission before the retired clamp, and whether the workspace is retired.
 *
 * Resolves under the governance inheritance model: the owners/admins of the organization that owns
 * the workspace are derived workspace admins, so this is the higher of any explicit grant and the
 * org-admin derivation.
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
  const grantOf = and(
    eq(permissions.userId, userId),
    eq(permissions.entityType, 'workspace'),
    eq(permissions.entityId, workspaceId)
  )
  let explicit: PermissionType | null
  let retired: boolean
  if (options?.forUpdate) {
    const [permissionRow] = await executor
      .select({ permissionType: permissions.permissionType })
      .from(permissions)
      .where(grantOf)
      .for('update')
      .limit(1)
    const [workspaceRow] = await executor
      .select({ retiredAt: workspace.retiredAt })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .limit(1)
    explicit = (permissionRow?.permissionType as PermissionType | undefined) ?? null
    retired = Boolean(workspaceRow?.retiredAt)
  } else {
    /** One round trip: the workspace's retired state with the caller's grant beside it. */
    const [row] = await executor
      .select({
        retiredAt: workspace.retiredAt,
        permissionType: sql<
          string | null
        >`(SELECT ${permissions.permissionType} FROM ${permissions} WHERE ${grantOf} LIMIT 1)`,
      })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .limit(1)
    explicit = (row?.permissionType as PermissionType | null | undefined) ?? null
    retired = Boolean(row?.retiredAt)
  }

  if (workspaceOrganizationId && explicit !== 'admin') {
    const memberQuery = executor
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, workspaceOrganizationId)))
    const [memberRow] = options?.forUpdate
      ? await memberQuery.for('update').limit(1)
      : await memberQuery.limit(1)
    if (isOrgAdminRole(memberRow?.role)) {
      return { permission: 'admin', retired }
    }
  }

  return { permission: explicit, retired }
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
