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
  rosterSearch: (id: string, search: string) =>
    [...organizationKeys.roster(id), 'search', search] as const,
  rosterMember: (id: string, userId: string) =>
    [...organizationKeys.roster(id), 'member', userId] as const,
  rosterWorkspaceScope: (id: string, workspaceId: string) =>
    [...organizationKeys.roster(id), 'workspace', workspaceId] as const,
  rosterWorkspace: (id: string, workspaceId: string, search: string) =>
    [...organizationKeys.rosterWorkspaceScope(id, workspaceId), search] as const,
  removalImpact: (id: string, userId: string) =>
    [...organizationKeys.detail(id), 'removal-impact', userId] as const,
}
