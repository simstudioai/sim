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
  effectiveAccesses: () => [...accessGrantKeys.all, 'effective'] as const,
  effectiveAccess: (organizationId: string, userId: string, workspaceId: string | null) =>
    [...accessGrantKeys.effectiveAccesses(), organizationId, userId, workspaceId ?? ''] as const,
  holderLists: () => [...accessGrantKeys.all, 'holders'] as const,
  holders: (organizationId: string, item: string, workspaceId: string | null) =>
    [...accessGrantKeys.holderLists(), organizationId, item, workspaceId ?? ''] as const,
}
