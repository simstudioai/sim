import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ARTICLE_PROPERTIES } from '@/tools/freshservice/outputs'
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
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Content as HTML',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Folder ID',
    },
    status: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: '1 draft, 2 published',
    },
    articleType: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: '1 permanent, 2 workaround',
    },
    tags: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated tags',
    },
    keywords: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated keywords',
    },
    reviewDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When to review it next (YYYY-MM-DD)',
    },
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
          ? Number(freshserviceId(params.folderId, 'folderId'))
          : undefined,
        status: freshserviceNumber(params.status, 'status'),
        article_type: freshserviceNumber(params.articleType, 'articleType'),
        tags: freshserviceList(params.tags),
        keywords: freshserviceList(params.keywords),
        review_date: params.reviewDate,
      }),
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
