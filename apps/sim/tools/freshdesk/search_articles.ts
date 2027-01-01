import { FRESHDESK_ARTICLE_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskSearchArticlesParams,
  FreshdeskSearchArticlesResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskSearchArticlesTool: ToolConfig<
  FreshdeskSearchArticlesParams,
  FreshdeskSearchArticlesResponse
> = {
  id: 'freshdesk_search_articles',
  name: 'Freshdesk Search Articles',
  description: 'Search knowledge base articles by keyword.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    term: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Keyword to search for',
    },
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/search/solutions', { term: params.term?.trim() }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { articles: mapFreshdeskList(await response.json(), FRESHDESK_ARTICLE_PROPERTIES) },
  }),
  outputs: {
    articles: {
      type: 'array',
      description: 'Matching articles',
      items: { type: 'object', properties: FRESHDESK_ARTICLE_PROPERTIES },
    },
  },
}
