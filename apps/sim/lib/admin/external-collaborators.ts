import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { permissions, workspace } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import type { AdminMutationActor } from '@/lib/admin/dashboard'
import { requireAdminTeamOrganization } from '@/lib/admin/organizations/personal'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/identity-lock'
import { setOrgMemberUsageLimit } from '@/lib/billing/organizations/member-limits'
import { getOrganizationMemberRole } from '@/lib/organizations/membership-read'

export async function updateDashboardExternalCollaboratorUsageLimit(
  organizationId: string,
  userId: string,
  usageLimitDollars: number | null,
  actor: AdminMutationActor
): Promise<void> {
  /** A personal organization's collaborators are its owner's own: it caps none of them. */
  await requireAdminTeamOrganization(organizationId)
  await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)

    if (await getOrganizationMemberRole(organizationId, userId, tx)) {
      throw new Error('Target user is an internal organization member')
    }

    const [externalPermission] = await tx
      .select({ userId: permissions.userId })
      .from(permissions)
      .innerJoin(
        workspace,
        and(eq(permissions.entityType, 'workspace'), eq(permissions.entityId, workspace.id))
      )
      .where(and(eq(permissions.userId, userId), eq(workspace.organizationId, organizationId)))
      .limit(1)
    if (!externalPermission) {
      throw new Error('User is not a current external collaborator for this organization')
    }

    await setOrgMemberUsageLimit(
      organizationId,
      userId,
      usageLimitDollars,
      actor.id ?? undefined,
      tx
    )
  })

  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description:
      usageLimitDollars === null
        ? 'Admin cleared external collaborator usage cap'
        : 'Admin updated external collaborator usage cap',
    metadata: { targetUserId: userId, usageLimitDollars },
  })
}
