import type { QueryClient } from '@tanstack/react-query'

export const ACCESS_GRANTS_STALE_TIME = 30 * 1000

export const accessGrantKeys = {
  all: ['accessGrants'] as const,
  lists: () => [...accessGrantKeys.all, 'list'] as const,
  organizationLists: (organizationId: string) =>
    [...accessGrantKeys.lists(), organizationId] as const,
  list: (organizationId: string, personalUserId?: string) =>
    [...accessGrantKeys.organizationLists(organizationId), personalUserId ?? ''] as const,
  details: () => [...accessGrantKeys.all, 'detail'] as const,
  detail: (organizationId: string, grantId: string) =>
    [...accessGrantKeys.details(), organizationId, grantId] as const,
  memberLists: () => [...accessGrantKeys.all, 'members'] as const,
  grantMembers: (organizationId: string, grantId: string) =>
    [...accessGrantKeys.memberLists(), organizationId, grantId] as const,
  memberLookup: (organizationId: string, grantId: string, userIds: readonly string[]) =>
    [...accessGrantKeys.memberLists(), 'lookup', organizationId, grantId, ...userIds] as const,
  members: (organizationId: string, grantId: string, search: string) =>
    [...accessGrantKeys.grantMembers(organizationId, grantId), search] as const,
  effectiveAccesses: () => [...accessGrantKeys.all, 'effective'] as const,
  effectiveAccess: (organizationId: string, userId: string, workspaceId: string | null) =>
    [...accessGrantKeys.effectiveAccesses(), organizationId, userId, workspaceId ?? ''] as const,
  holderLists: () => [...accessGrantKeys.all, 'holders'] as const,
  holders: (
    organizationId: string,
    item: string,
    workspaceId: string | null,
    memberLimit: number
  ) =>
    [
      ...accessGrantKeys.holderLists(),
      organizationId,
      item,
      workspaceId ?? '',
      memberLimit,
    ] as const,
}

/**
 * Refreshes the effective-access and item-holder views. Anything that moves what a person can use
 * moves them: a grant, a permission group's config, members or workspaces, or organization
 * membership.
 */
export function invalidateAccessViews(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: accessGrantKeys.effectiveAccesses() })
  void queryClient.invalidateQueries({ queryKey: accessGrantKeys.holderLists() })
}

/** Whether `queryKey` starts with `prefix`, for keeping a placeholder within one scope. */
export function hasKeyPrefix(queryKey: readonly unknown[] | undefined, prefix: readonly unknown[]) {
  return prefix.every((part, index) => queryKey?.[index] === part)
}
