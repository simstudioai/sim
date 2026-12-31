import type { PersonalSearchIntegrationsQuery } from '@/lib/api/contracts/knowledge/personal-integrations'

export const personalSearchIntegrationKeys = {
  all: ['personal-search-integrations'] as const,
  lists: () => [...personalSearchIntegrationKeys.all, 'list'] as const,
  list: (query: PersonalSearchIntegrationsQuery) =>
    [...personalSearchIntegrationKeys.lists(), query] as const,
}
