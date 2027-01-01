import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ARTICLE_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_ARTICLE_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceArticleResponse,
  FreshserviceUpdateArticleParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceId,
  freshserviceList,
  freshserviceNumber,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import { freshworksNumericId } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateArticleTool: ToolConfig<
  FreshserviceUpdateArticleParams,
  FreshserviceArticleResponse
> = {
  id: 'freshservice_update_article',
  name: 'Freshservice Update Article',
  description: 'Change a solution article, or publish it by setting status to 2.',
  version: '1.0.0',
  effect: 'write',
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
    ...FRESHSERVICE_ARTICLE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/solutions/articles/${freshserviceId(params.articleId, 'articleId')}`
      ),
    method: 'PUT',
    body: (params) =>
      freshserviceBody({
        title: params.title,
        description: params.description,
        folder_id: params.folderId
          ? freshworksNumericId(freshserviceId(params.folderId, 'folderId'), 'folderId')
          : undefined,
        status: freshserviceNumber(params.status, 'status'),
        article_type: freshserviceNumber(params.articleType, 'articleType'),
        tags: freshserviceList(params.tags, 'tags'),
        keywords: freshserviceList(params.keywords, 'keywords'),
        review_date: params.reviewDate,
      }),
  },
  transformResponse: async (response) => {
    if (response.status === 206) {
      throw new Error('The article is waiting for approval, so nothing was changed')
    }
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
