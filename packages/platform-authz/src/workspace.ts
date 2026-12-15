import { db } from '@sim/db'
import { member, organization, permissions, workspace } from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { isOrgAdminRole, type PermissionType } from './predicates'

export * from './predicates'

/**
 * The caller's workspace permission before the retired clamp, and whether the workspace is retired.
 *
 * Resolves under the governance inheritance model: the owners/admins of the team organization that
 * owns the workspace are derived workspace admins, so this is the higher of any explicit grant and
 * the org-admin derivation. A personal organization derives nothing: it can hold a collaborator's
 * fork of its owner's workspace, which its owner has no say over.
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
  const permissionQuery = executor
    .select({ permissionType: permissions.permissionType, retiredAt })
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

  const explicit = (permissionRow?.permissionType as PermissionType | undefined) ?? null

  if (workspaceOrganizationId && explicit !== 'admin') {
    const memberQuery = executor
      .select({ role: member.role, retiredAt })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(
        and(
          eq(member.userId, userId),
          eq(member.organizationId, workspaceOrganizationId),
          eq(organization.kind, 'team')
        )
      )
    const [memberRow] = options?.forUpdate
      ? await memberQuery.for('update', { of: member }).limit(1)
      : await memberQuery.limit(1)
    if (isOrgAdminRole(memberRow?.role)) {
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
