import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ARTICLE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceArticlesPageResponse,
  FreshserviceSearchArticlesParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPageOf,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

/** Search returns at most 30 per page whatever is asked, so larger sizes are read as 30. */
const MAX_SEARCH_PAGE = 30

function searchPage(params: { page?: number; perPage?: number }) {
  const perPage = freshserviceNumber(params.perPage, 'perPage')
  return {
    page: params.page,
    perPage: perPage === undefined ? undefined : Math.min(perPage, MAX_SEARCH_PAGE),
  }
}

export const freshserviceSearchArticlesTool: ToolConfig<
  FreshserviceSearchArticlesParams,
  FreshserviceArticlesPageResponse
> = {
  id: 'freshservice_search_articles',
  name: 'Freshservice Search Articles',
  description: 'Search published solution articles.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    searchTerm: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Words to search for',
    },
    userEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Search as this user; the API key must be allowed to act for them',
    },
    page: FRESHSERVICE_PAGE_PARAMS.page,
    perPage: {
      ...FRESHSERVICE_PAGE_PARAMS.perPage,
      description: 'Results per page, at most 30 (default 30); larger values return 30',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/solutions/articles/search', {
        search_term: params.searchTerm,
        user_email: params.userEmail?.trim(),
        ...freshservicePage(searchPage(params)),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        articles: toArray(data.articles).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_ARTICLE_PROPERTIES)
        ),
        nextPage: freshserviceNextPageOf(
          toRecord(data.meta).total_items,
          params?.page,
          params ? searchPage(params).perPage : undefined
        ),
      },
    }
  },
  outputs: {
    articles: {
      type: 'array',
      description: 'Articles on this page',
      items: { type: 'object', properties: FRESHSERVICE_ARTICLE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
