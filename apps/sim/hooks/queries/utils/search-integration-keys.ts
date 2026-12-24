export const SEARCH_INTEGRATIONS_STALE_TIME = 30_000
export const SEARCH_INTEGRATION_ACCOUNTS_STALE_TIME = 0

export const searchIntegrationKeys = {
  all: ['search-integrations'] as const,
  lists: () => [...searchIntegrationKeys.all, 'list'] as const,
  list: (organizationId: string) => [...searchIntegrationKeys.lists(), organizationId] as const,
  accounts: (organizationId: string, connectorType: string, owners: string) =>
    [...searchIntegrationKeys.all, 'accounts', organizationId, connectorType, owners] as const,
}
