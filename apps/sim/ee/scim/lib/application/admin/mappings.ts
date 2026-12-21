import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import {
  scimConnection,
  scimGroup,
  scimGroupMapping,
  scimGroupMember,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, count, eq, inArray, sql } from 'drizzle-orm'
import type { ScimGroupMappingView } from '@/lib/api/contracts/organization-scim'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  assertWorkspaceInOrganization,
  requireConnection,
} from '@/ee/scim/lib/application/admin/connection-view'
import {
  defineAuthorizedScimAdminUseCase,
  type ScimAdminUseCaseArgs,
} from '@/ee/scim/lib/application/authorized-scim-admin-use-case'
import { scimAdminOperations } from '@/ee/scim/lib/application/operations'
import { mappingTargetKind } from '@/ee/scim/lib/projection/directory-grants'
import { type MappingRow, PROJECTION_TARGET_KINDS } from '@/ee/scim/lib/projection/grants'
import { reconcileUsersProjectionInBatches } from '@/ee/scim/lib/projection/reconcile-user'

/**
 * Mapping directory groups onto Sim access.
 *
 * A pushed group means nothing until an administrator says what it stands for:
 * a workspace at a level, or the organization admin role. Changing a mapping
 * re-projects every member of the group at once, so the change takes effect
 * without waiting for the directory's next cycle.
 *
 * Legacy `permission_group` rows, kept until a data cleanup deletes them, are
 * left out of every listing and are never projected.
 */

const MAPPING_COLUMNS = {
  id: scimGroupMapping.id,
  groupId: scimGroupMapping.groupId,
  targetKind: mappingTargetKind,
  workspaceId: scimGroupMapping.workspaceId,
  permissionType: scimGroupMapping.permissionType,
  role: scimGroupMapping.role,
} as const

function toMappingView(
  row: MappingRow & { id: string; groupId: string; groupDisplayName: string }
): ScimGroupMappingView {
  return {
    id: row.id,
    groupId: row.groupId,
    groupDisplayName: row.groupDisplayName,
    targetKind: row.targetKind,
    workspaceId: row.workspaceId,
    permissionType: row.permissionType,
    role: row.role,
  }
}

export const listScimGroupMappings = defineAuthorizedScimAdminUseCase({
  operation: scimAdminOperations.read,
  async execute({ input }: ScimAdminUseCaseArgs<{ organizationId: string }>) {
    const [connection] = await db
      .select({ id: scimConnection.id })
      .from(scimConnection)
      .where(eq(scimConnection.organizationId, input.organizationId))
      .limit(1)
    if (!connection) return { groups: [] }

    const [groups, mappings, counts] = await Promise.all([
      db
        .select({ id: scimGroup.id, displayName: scimGroup.displayName })
        .from(scimGroup)
        .where(eq(scimGroup.connectionId, connection.id))
        .orderBy(scimGroup.displayName),
      db
        .select({
          ...MAPPING_COLUMNS,
          groupDisplayName: scimGroup.displayName,
          workspaceName: workspace.name,
        })
        .from(scimGroupMapping)
        .innerJoin(scimGroup, eq(scimGroup.id, scimGroupMapping.groupId))
        .leftJoin(
          workspace,
          and(
            eq(workspace.id, scimGroupMapping.workspaceId),
            eq(workspace.organizationId, input.organizationId)
          )
        )
        .where(
          and(
            eq(scimGroup.connectionId, connection.id),
            inArray(scimGroupMapping.targetKind, PROJECTION_TARGET_KINDS)
          )
        ),
      db
        .select({ groupId: scimGroupMember.groupId, value: count() })
        .from(scimGroupMember)
        .innerJoin(scimGroup, eq(scimGroup.id, scimGroupMember.groupId))
        .where(eq(scimGroup.connectionId, connection.id))
        .groupBy(scimGroupMember.groupId),
    ])

    const memberCounts = new Map(counts.map((row) => [row.groupId, Number(row.value)]))
    const mappingsByGroup = new Map<string, ScimGroupMappingView[]>()
    for (const row of mappings) {
      const list = mappingsByGroup.get(row.groupId) ?? []
      list.push({ ...toMappingView(row), workspaceName: row.workspaceName })
      mappingsByGroup.set(row.groupId, list)
    }

    return {
      groups: groups.map((group) => ({
        id: group.id,
        displayName: group.displayName,
        memberCount: memberCounts.get(group.id) ?? 0,
        mappings: mappingsByGroup.get(group.id) ?? [],
      })),
    }
  },
})

/** Re-runs the projection for every member of a group whose mapping changed. */
async function reconcileGroupMembers(params: {
  connectionId: string
  organizationId: string
  groupId: string
}): Promise<number> {
  const members = await db
    .select({ scimUserId: scimGroupMember.scimUserId })
    .from(scimGroupMember)
    .where(eq(scimGroupMember.groupId, params.groupId))

  await reconcileUsersProjectionInBatches({
    connectionId: params.connectionId,
    organizationId: params.organizationId,
    scimUserIds: members.map((row) => row.scimUserId),
  })
  return members.length
}

async function requireGroup(connectionId: string, groupId: string) {
  const [group] = await db
    .select({ id: scimGroup.id, displayName: scimGroup.displayName })
    .from(scimGroup)
    .where(and(eq(scimGroup.id, groupId), eq(scimGroup.connectionId, connectionId)))
    .limit(1)
  if (!group) throw new OrchestrationError('not_found', 'Directory group not found')
  return group
}

export type UpsertScimGroupMappingInput = { organizationId: string } & (
  | {
      targetKind: 'workspace'
      groupId: string
      workspaceId: string
      permissionType: 'admin' | 'write' | 'read'
    }
  | { targetKind: 'org_role'; groupId: string; role: 'admin' }
)

/** What a mapping grants, as its audit entries record it. */
function auditedMapping(mapping: MappingRow & { id: string }): Record<string, unknown> {
  return {
    mappingId: mapping.id,
    targetKind: mapping.targetKind,
    ...(mapping.workspaceId
      ? { targetWorkspaceId: mapping.workspaceId, permissionType: mapping.permissionType }
      : { role: mapping.role }),
  }
}

export const upsertScimGroupMapping = defineAuthorizedScimAdminUseCase({
  operation: scimAdminOperations.upsertMapping,
  async execute({ input, context }: ScimAdminUseCaseArgs<UpsertScimGroupMappingInput>) {
    const connection = await requireConnection(context.organizationId)
    const group = await requireGroup(connection.id, input.groupId)
    if (input.targetKind === 'workspace') {
      await assertWorkspaceInOrganization(context.organizationId, input.workspaceId)
    }

    const values = {
      id: generateId(),
      groupId: group.id,
      targetKind: input.targetKind,
      workspaceId: input.targetKind === 'workspace' ? input.workspaceId : null,
      permissionType: input.targetKind === 'workspace' ? input.permissionType : null,
      role: input.targetKind === 'org_role' ? input.role : null,
      createdBy: context.actorUserId,
    }

    /**
     * The uniqueness index is on a `coalesce` of the target columns — an
     * expression, not a column list — so it cannot be named as a conflict
     * target; a concurrent insert of the same pair loses on the index and the
     * row that won is updated instead.
     */
    const targetId = values.workspaceId ?? values.role
    const { mapping, previousPermissionType } = await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, context.organizationId)
      const [inserted] = await tx
        .insert(scimGroupMapping)
        .values(values)
        .onConflictDoNothing()
        .returning(MAPPING_COLUMNS)
      if (inserted) return { mapping: inserted, previousPermissionType: null }

      const sameTarget = and(
        eq(scimGroupMapping.groupId, group.id),
        eq(scimGroupMapping.targetKind, input.targetKind),
        sql`coalesce(${scimGroupMapping.workspaceId}, ${scimGroupMapping.role}) = ${targetId}`
      )
      const [existing] = await tx
        .select({ permissionType: scimGroupMapping.permissionType })
        .from(scimGroupMapping)
        .where(sameTarget)
        .limit(1)
      const [updated] = await tx
        .update(scimGroupMapping)
        .set({ permissionType: values.permissionType, createdBy: context.actorUserId })
        .where(sameTarget)
        .returning(MAPPING_COLUMNS)
      if (!updated) throw new OrchestrationError('internal', 'The mapping could not be written')
      return { mapping: updated, previousPermissionType: existing?.permissionType ?? null }
    })

    const reconciledUsers = await reconcileGroupMembers({
      connectionId: connection.id,
      organizationId: context.organizationId,
      groupId: group.id,
    })

    return {
      mapping: toMappingView({ ...mapping, groupDisplayName: group.displayName }),
      reconciledUsers,
      previousPermissionType,
    }
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.SCIM_GROUP_MAPPING_UPSERTED,
    resourceType: AuditResourceType.SCIM_GROUP,
    resourceId: result.mapping.groupId,
    resourceName: result.mapping.groupDisplayName,
    metadata: {
      ...auditedMapping(result.mapping),
      ...(result.previousPermissionType
        ? { previousPermissionType: result.previousPermissionType }
        : {}),
    },
  }),
})

export const deleteScimGroupMapping = defineAuthorizedScimAdminUseCase({
  operation: scimAdminOperations.deleteMapping,
  async execute({
    input,
    context,
  }: ScimAdminUseCaseArgs<{ organizationId: string; mappingId: string }>) {
    const connection = await requireConnection(context.organizationId)

    const [found] = await db
      .select({ groupDisplayName: scimGroup.displayName })
      .from(scimGroupMapping)
      .innerJoin(scimGroup, eq(scimGroup.id, scimGroupMapping.groupId))
      .where(
        and(eq(scimGroupMapping.id, input.mappingId), eq(scimGroup.connectionId, connection.id))
      )
      .limit(1)
    if (!found) throw new OrchestrationError('not_found', 'Mapping not found')

    const [deleted] = await db
      .delete(scimGroupMapping)
      .where(eq(scimGroupMapping.id, input.mappingId))
      .returning(MAPPING_COLUMNS)
    if (!deleted) throw new OrchestrationError('not_found', 'Mapping not found')
    const mapping = { ...deleted, groupDisplayName: found.groupDisplayName }

    const reconciledUsers = await reconcileGroupMembers({
      connectionId: connection.id,
      organizationId: context.organizationId,
      groupId: mapping.groupId,
    })

    return { success: true as const, reconciledUsers, mapping }
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.SCIM_GROUP_MAPPING_DELETED,
    resourceType: AuditResourceType.SCIM_GROUP,
    resourceId: result.mapping.groupId,
    resourceName: result.mapping.groupDisplayName,
    metadata: auditedMapping(result.mapping),
  }),
})
