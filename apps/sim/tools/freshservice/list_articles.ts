import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ARTICLE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceArticlesPageResponse,
  FreshserviceListArticlesParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListArticlesTool: ToolConfig<
  FreshserviceListArticlesParams,
  FreshserviceArticlesPageResponse
> = {
  id: 'freshservice_list_articles',
  name: 'Freshservice List Articles',
  description: 'List the articles in a solution folder.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Folder ID',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
    },
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 100 (default 30)',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/solutions/articles', {
        folder_id: freshserviceId(params.folderId, 'folderId'),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        articles: toArray(data.articles).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_ARTICLE_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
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
