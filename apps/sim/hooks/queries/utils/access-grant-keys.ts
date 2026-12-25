import type { QueryClient } from '@tanstack/react-query'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { personalSearchIntegrationKeys } from '@/hooks/queries/utils/personal-search-integration-keys'
import { searchIntegrationKeys } from '@/hooks/queries/utils/search-integration-keys'
import { searchSourceKeys } from '@/hooks/queries/utils/search-source-keys'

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
 * Refreshes the effective-access and item-holder views and which Search sources the viewer can use,
 * and drops the results and documents read through them, so none outlives access the viewer lost.
 * Anything that moves what a person can use moves them: a grant, a permission group's config,
 * members or workspaces, or organization membership.
 */
export function invalidateAccessViews(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: accessGrantKeys.effectiveAccesses() })
  void queryClient.invalidateQueries({ queryKey: accessGrantKeys.holderLists() })
  void queryClient.invalidateQueries({ queryKey: searchIntegrationKeys.lists() })
  void queryClient.invalidateQueries({ queryKey: searchSourceKeys.lists() })
  void queryClient.invalidateQueries({ queryKey: personalSearchIntegrationKeys.lists() })
  void queryClient.resetQueries({ queryKey: knowledgeKeys.searches() })
  void queryClient.resetQueries({ queryKey: knowledgeKeys.details() })
}

/** Whether `queryKey` starts with `prefix`, for keeping a placeholder within one scope. */
export function hasKeyPrefix(queryKey: readonly unknown[] | undefined, prefix: readonly unknown[]) {
  return prefix.every((part, index) => queryKey?.[index] === part)
}
