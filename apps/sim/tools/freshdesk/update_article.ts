import { FRESHDESK_ARTICLE_PROPERTIES } from '@/tools/freshdesk/outputs'
import {
  FRESHDESK_ARTICLE_ID_PARAM,
  FRESHDESK_ARTICLE_PARAMS,
  freshdeskArticleBody,
} from '@/tools/freshdesk/params'
import type {
  FreshdeskArticleResponse,
  FreshdeskUpdateArticleParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksBody,
  freshworksWholeNumber,
  mapFreshworksFields,
  requireChanges,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskUpdateArticleTool: ToolConfig<
  FreshdeskUpdateArticleParams,
  FreshdeskArticleResponse
> = {
  id: 'freshdesk_update_article',
  name: 'Freshdesk Update Article',
  description:
    'Change a knowledge base article. Only the fields given are changed; setting only status 1 unpublishes it.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_ARTICLE_ID_PARAM,
    ...FRESHDESK_ARTICLE_PARAMS,
    agentId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the agent credited as the author',
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/solutions/articles/${freshdeskId(params.articleId, 'articleId')}`
      ),
    method: 'PUT',
    body: (params) =>
      requireChanges(
        freshworksBody({
          ...freshdeskArticleBody(params),
          agent_id: freshworksWholeNumber(params.agentId, 'agentId'),
        })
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
