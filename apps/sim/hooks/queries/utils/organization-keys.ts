export const ORGANIZATION_ROSTER_STALE_TIME = 30 * 1000
export const ORGANIZATION_WORKSPACES_STALE_TIME = 60 * 1000

export const organizationKeys = {
  all: ['organizations'] as const,
  lists: () => [...organizationKeys.all, 'list'] as const,
  details: () => [...organizationKeys.all, 'detail'] as const,
  detail: (id: string) => [...organizationKeys.details(), id] as const,
  summary: (id: string) => [...organizationKeys.detail(id), 'summary'] as const,
  subscription: (id: string) => [...organizationKeys.detail(id), 'subscription'] as const,
  billing: (id: string) => [...organizationKeys.detail(id), 'billing'] as const,
  planSeats: (id: string) => [...organizationKeys.billing(id), 'plan-seats'] as const,
  billingSummary: (id: string) => [...organizationKeys.billing(id), 'summary'] as const,
  paymentMethod: (id: string) => [...organizationKeys.billing(id), 'payment-method'] as const,
  sponsorship: (id: string) => [...organizationKeys.billing(id), 'sponsorship'] as const,
  members: (id: string) => [...organizationKeys.detail(id), 'members'] as const,
  memberSearch: (id: string, search: string) =>
    [...organizationKeys.members(id), 'search', search] as const,
  memberUsage: (id: string) => [...organizationKeys.detail(id), 'member-usage'] as const,
  memberUsageLimits: (id: string) =>
    [...organizationKeys.detail(id), 'member-usage-limit'] as const,
  memberUsageLimit: (id: string, userId: string) =>
    [...organizationKeys.memberUsageLimits(id), userId] as const,
  defaultMemberUsageLimit: (id: string) =>
    [...organizationKeys.detail(id), 'default-member-usage-limit'] as const,
  roster: (id: string) => [...organizationKeys.detail(id), 'roster'] as const,
  workspaces: (id: string) => [...organizationKeys.detail(id), 'workspaces'] as const,
  workspaceSearch: (id: string, search: string) =>
    [...organizationKeys.workspaces(id), 'search', search] as const,
  removalImpact: (id: string, userIds: readonly string[]) =>
    [...organizationKeys.detail(id), 'removal-impact', userIds] as const,
}
