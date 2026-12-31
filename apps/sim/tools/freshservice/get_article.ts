import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ARTICLE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceArticleResponse,
  FreshserviceGetArticleParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetArticleTool: ToolConfig<
  FreshserviceGetArticleParams,
  FreshserviceArticleResponse
> = {
  id: 'freshservice_get_article',
  name: 'Freshservice Get Article',
  description: 'Read a solution article.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    articleId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Article ID',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/solutions/articles/${freshserviceId(params.articleId, 'articleId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { article: mapFreshservice(data.article, FRESHSERVICE_ARTICLE_PROPERTIES) },
    }
  },
  outputs: {
    article: {
      type: 'object',
      description: 'The article',
      properties: FRESHSERVICE_ARTICLE_PROPERTIES,
    },
  },
}
