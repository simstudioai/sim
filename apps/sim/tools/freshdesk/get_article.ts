import { FRESHDESK_ARTICLE_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_ARTICLE_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskArticleIdParams, FreshdeskArticleResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskGetArticleTool: ToolConfig<
  FreshdeskArticleIdParams,
  FreshdeskArticleResponse
> = {
  id: 'freshdesk_get_article',
  name: 'Freshdesk Get Article',
  description: 'Read a knowledge base article by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_ARTICLE_ID_PARAM,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/solutions/articles/${freshdeskId(params.articleId, 'articleId')}`
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { article: mapFreshworksFields(await response.json(), FRESHDESK_ARTICLE_PROPERTIES) },
  }),
  outputs: {
    article: {
      type: 'object',
      description: 'The article',
      properties: FRESHDESK_ARTICLE_PROPERTIES,
    },
  },
}
