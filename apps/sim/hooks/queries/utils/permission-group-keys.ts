export const PERMISSION_GROUP_MEMBERS_STALE_TIME = 30 * 1000
export const PERMISSION_GROUPS_STALE_TIME = 60 * 1000

export const permissionGroupKeys = {
  all: ['permissionGroups'] as const,
  lists: () => [...permissionGroupKeys.all, 'list'] as const,
  list: (organizationId?: string) =>
    [...permissionGroupKeys.lists(), organizationId ?? ''] as const,
  details: () => [...permissionGroupKeys.all, 'detail'] as const,
  detail: (organizationId?: string, id?: string) =>
    [...permissionGroupKeys.details(), organizationId ?? '', id ?? ''] as const,
  members: (organizationId?: string, id?: string) =>
    [...permissionGroupKeys.detail(organizationId, id), 'members'] as const,
  memberList: (organizationId: string, id: string, search: string) =>
    [...permissionGroupKeys.members(organizationId, id), search] as const,
  userConfigs: () => [...permissionGroupKeys.all, 'userConfig'] as const,
  userConfig: (workspaceId?: string) =>
    [...permissionGroupKeys.userConfigs(), workspaceId ?? ''] as const,
  orgWorkspaces: (organizationId?: string) =>
    [...permissionGroupKeys.all, 'orgWorkspaces', organizationId ?? ''] as const,
  orgWorkspaceSearch: (organizationId: string, search: string) =>
    [...permissionGroupKeys.orgWorkspaces(organizationId), 'search', search] as const,
  orgWorkspace: (organizationId: string, workspaceId: string) =>
    [...permissionGroupKeys.orgWorkspaces(organizationId), 'id', workspaceId] as const,
  orgWorkspacesByIds: (organizationId: string, workspaceIds: readonly string[]) =>
    [...permissionGroupKeys.orgWorkspaces(organizationId), 'ids', ...workspaceIds] as const,
  computerUseAvailability: (scope: 'workspace' | 'organization', id?: string) =>
    [...permissionGroupKeys.all, 'computerUseAvailability', scope, id ?? ''] as const,
}
