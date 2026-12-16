import type { OrganizationWorkspaceGroup } from '@/lib/api/contracts/organization-workspaces'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'

/**
 * Query keys for the organization's workspace directory. Nested under
 * `organizationKeys.detail(orgId)`, so removing a member, which retires their member workspace,
 * also refreshes the directory.
 */
export const organizationWorkspaceKeys = {
  all: (organizationId: string) =>
    [...organizationKeys.detail(organizationId), 'workspace-directory'] as const,
  lists: (organizationId: string) =>
    [...organizationWorkspaceKeys.all(organizationId), 'list'] as const,
  list: (organizationId: string, group: OrganizationWorkspaceGroup, search: string) =>
    [...organizationWorkspaceKeys.lists(organizationId), group, search] as const,
  inactiveReport: (organizationId: string) =>
    [...organizationWorkspaceKeys.all(organizationId), 'inactive-report'] as const,
  memberWorkspace: (organizationId: string, memberUserId: string) =>
    [...organizationWorkspaceKeys.all(organizationId), 'member-workspace', memberUserId] as const,
}
