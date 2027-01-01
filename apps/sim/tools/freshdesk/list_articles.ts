import { FRESHDESK_ARTICLE_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskArticlesResponse,
  FreshdeskListArticlesParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_PAGE_PARAMS,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskNextPage,
  freshdeskPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListArticlesTool: ToolConfig<
  FreshdeskListArticlesParams,
  FreshdeskArticlesResponse
> = {
  id: 'freshdesk_list_articles',
  name: 'Freshdesk List Articles',
  description: 'List the knowledge base articles in a folder.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the knowledge base folder',
    },
    ...FRESHDESK_PAGE_PARAMS,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/solutions/folders/${freshdeskId(params.folderId, 'folderId')}/articles`,
        freshdeskPage(params)
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      articles: mapFreshdeskList(await response.json(), FRESHDESK_ARTICLE_PROPERTIES),
      nextPage: freshdeskNextPage(response),
    },
  }),
  outputs: {
    articles: {
      type: 'array',
      description: 'Articles on this page',
      items: { type: 'object', properties: FRESHDESK_ARTICLE_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
