export const CUSTOM_SOURCES_STALE_TIME = 30_000

export const customSourceKeys = {
  all: ['custom-search-sources'] as const,
  organization: (organizationId: string) => [...customSourceKeys.all, organizationId] as const,
  list: (organizationId: string) =>
    [...customSourceKeys.organization(organizationId), 'list'] as const,
  detail: (organizationId: string, sourceId: string) =>
    [...customSourceKeys.organization(organizationId), 'detail', sourceId] as const,
  search: (organizationId: string, sourceId: string) =>
    [...customSourceKeys.organization(organizationId), 'search', sourceId] as const,
}
