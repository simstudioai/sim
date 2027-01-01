import { FRESHDESK_ARTICLE_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_ARTICLE_PARAMS, freshdeskArticleBody } from '@/tools/freshdesk/params'
import type {
  FreshdeskArticleResponse,
  FreshdeskCreateArticleParams,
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
  mapFreshworksFields,
  requireParams,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskCreateArticleTool: ToolConfig<
  FreshdeskCreateArticleParams,
  FreshdeskArticleResponse
> = {
  id: 'freshdesk_create_article',
  name: 'Freshdesk Create Article',
  description: 'Write a knowledge base article in a folder, as a draft or published.',
  version: '1.0.0',
  effect: 'write',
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
    ...requireParams(FRESHDESK_ARTICLE_PARAMS, ['title', 'description', 'status']),
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/solutions/folders/${freshdeskId(params.folderId, 'folderId')}/articles`
      ),
    method: 'POST',
    body: (params) => freshdeskArticleBody(params),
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
