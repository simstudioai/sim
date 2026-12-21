import { AuditAction, auditChanges, AuditResourceType } from '@sim/audit'
import {
  defineAuthorizedPermissionGroupUseCase,
  type PermissionGroupInput,
  type PermissionGroupOrganizationInput,
} from '@/lib/permission-groups/application/authorized-permission-group-use-case'
import { permissionGroupOperations } from '@/lib/permission-groups/application/operations'
import { listUnavailableFeatures } from '@/lib/permission-groups/feature-availability'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  parsePermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import {
  createPermissionGroupRecord,
  deletePermissionGroupRecord,
  type PermissionGroupChanges,
  requirePermissionGroup,
  updatePermissionGroupRecord,
} from '@/lib/permission-groups/group-manager'
import {
  listPermissionGroupRecords,
  listPermissionGroupWorkspaceRecords,
  type PermissionGroupListOptions,
  type PermissionGroupSortBy,
  type PermissionGroupWorkspaceSortBy,
} from '@/lib/permission-groups/list'
import { getGroupWorkspaces } from '@/lib/permission-groups/repository'

export const listPermissionGroups = defineAuthorizedPermissionGroupUseCase({
  operation: permissionGroupOperations.list,
  async execute({
    input,
  }: {
    input: PermissionGroupOrganizationInput &
      PermissionGroupListOptions<PermissionGroupSortBy> & { search?: string }
  }) {
    const [page, unavailableFeatures] = await Promise.all([
      listPermissionGroupRecords(input.organizationId, input),
      listUnavailableFeatures(input.organizationId),
    ])
    return { ...page, unavailableFeatures }
  },
})

export const getPermissionGroup = defineAuthorizedPermissionGroupUseCase({
  operation: permissionGroupOperations.read,
  async execute({ input }: { input: PermissionGroupInput }) {
    const group = await requirePermissionGroup(input.organizationId, input.groupId)
    const workspaces = group.isDefault ? [] : await getGroupWorkspaces(group.id)
    return {
      ...group,
      config: parsePermissionGroupConfig(group.config),
      workspaces,
      workspaceIds: workspaces.map((workspace) => workspace.id),
    }
  },
})

export const createPermissionGroup = defineAuthorizedPermissionGroupUseCase({
  operation: permissionGroupOperations.create,
  execute: ({
    input,
    context,
  }: {
    input: PermissionGroupOrganizationInput & { changes: PermissionGroupChanges & { name: string } }
    context: { userId: string }
  }) => createPermissionGroupRecord(input.organizationId, context.userId, input.changes),
  projectAudit: ({ result }) => ({
    action: AuditAction.PERMISSION_GROUP_CREATED,
    resourceType: AuditResourceType.PERMISSION_GROUP,
    resourceId: result.id,
    resourceName: result.name,
    description: `Created permission group "${result.name}"`,
    metadata: {
      isDefault: result.isDefault,
      workspaceIds: result.workspaceIds,
      changes: auditChanges({ ...DEFAULT_PERMISSION_GROUP_CONFIG }, { ...result.config }),
    },
  }),
})

export const updatePermissionGroup = defineAuthorizedPermissionGroupUseCase({
  operation: permissionGroupOperations.update,
  execute: ({ input }: { input: PermissionGroupInput & { changes: PermissionGroupChanges } }) =>
    updatePermissionGroupRecord(input.organizationId, input.groupId, input.changes),
  projectAudit: ({ result: { group, previous } }) => ({
    action: AuditAction.PERMISSION_GROUP_UPDATED,
    resourceType: AuditResourceType.PERMISSION_GROUP,
    resourceId: group.id,
    resourceName: group.name,
    description: `Updated permission group "${group.name}"`,
    metadata: {
      changes: [
        ...auditChanges(previous, {
          name: group.name,
          description: group.description,
          isDefault: group.isDefault,
        }),
        ...auditChanges({ ...previous.config }, { ...group.config }),
      ],
      workspaceIdsAdded: group.workspaceIds.filter((id) => !previous.workspaceIds.includes(id)),
      workspaceIdsRemoved: previous.workspaceIds.filter((id) => !group.workspaceIds.includes(id)),
    },
  }),
})

export const deletePermissionGroup = defineAuthorizedPermissionGroupUseCase({
  operation: permissionGroupOperations.delete,
  execute: ({ input }: { input: PermissionGroupInput }) =>
    deletePermissionGroupRecord(input.organizationId, input.groupId),
  projectAudit: ({ result }) => ({
    action: AuditAction.PERMISSION_GROUP_DELETED,
    resourceType: AuditResourceType.PERMISSION_GROUP,
    resourceId: result.id,
    resourceName: result.name,
    description: `Deleted permission group "${result.name}"`,
    metadata: {
      isDefault: result.isDefault,
      workspaceIds: result.workspaceIds,
      changes: auditChanges(
        { ...parsePermissionGroupConfig(result.config) },
        { ...DEFAULT_PERMISSION_GROUP_CONFIG }
      ),
    },
  }),
})

export const listPermissionGroupWorkspaces = defineAuthorizedPermissionGroupUseCase({
  operation: permissionGroupOperations.listWorkspaces,
  execute: ({
    input,
  }: {
    input: PermissionGroupOrganizationInput &
      PermissionGroupListOptions<PermissionGroupWorkspaceSortBy> & {
        search?: string
        liveOnly?: boolean
        ids?: string[]
        offset?: number
      }
  }) => listPermissionGroupWorkspaceRecords(input.organizationId, input),
})
