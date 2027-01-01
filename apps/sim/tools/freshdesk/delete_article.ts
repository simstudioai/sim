import { FRESHDESK_ARTICLE_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskArticleIdParams, FreshdeskArticleIdResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
  parseFreshdeskId,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskDeleteArticleTool: ToolConfig<
  FreshdeskArticleIdParams,
  FreshdeskArticleIdResponse
> = {
  id: 'freshdesk_delete_article',
  name: 'Freshdesk Delete Article',
  description: 'Delete a knowledge base article and all its translations. This cannot be undone.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_ARTICLE_ID_PARAM,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/solutions/articles/${freshdeskId(params.articleId, 'articleId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { articleId: parseFreshdeskId(params?.articleId) ?? '' },
  }),
  outputs: {
    articleId: { type: 'string', description: 'ID of the deleted article' },
  },
}
