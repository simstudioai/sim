import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { OutputProperty, ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  ARTICLE_SUMMARY_OUTPUT_PROPERTIES,
  buildZendeskUrl,
  pickDeclared,
  readZendeskJson,
  ZENDESK_ACCOUNT_PARAMS,
  type ZendeskAccountParams,
  zendeskJsonHeaders,
} from '@/tools/zendesk/types'

const ARTICLE_PROPERTIES = {
  ...ARTICLE_SUMMARY_OUTPUT_PROPERTIES,
  body: { type: 'string', description: 'HTML body of the article', optional: true },
} as const satisfies Record<string, OutputProperty>

interface ZendeskGetArticleParams extends ZendeskAccountParams {
  articleId: string
  articleLocale?: string
}

interface ZendeskGetArticleResponse {
  success: boolean
  output: { article: Record<string, unknown>; success: boolean }
}

/** @see https://developer.zendesk.com/api-reference/help_center/help-center-api/articles/#show-article */
export const zendeskGetArticleTool: ToolConfig<ZendeskGetArticleParams, ZendeskGetArticleResponse> =
  {
    id: 'zendesk_get_article',
    name: 'Get Help Center Article from Zendesk',
    description: 'Get a Help Center article with its full HTML body',
    version: '1.0.0',
    effect: 'read',

    oauth: ZENDESK_CREDENTIAL_OAUTH,

    params: {
      ...ZENDESK_ACCOUNT_PARAMS,
      articleId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Article ID as a numeric string (e.g., "360026053753")',
      },
      articleLocale: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Help Center locale (e.g., "en-us"). Omit for the default',
      },
    },

    request: {
      url: (params) => {
        if (params.articleLocale?.trim() === '*') {
          throw new Error('articleLocale must be a single locale, such as "en-us"')
        }
        const locale = params.articleLocale
          ? `/${safeUrlPathSegment(params.articleLocale, 'articleLocale')}`
          : ''
        return buildZendeskUrl(
          params.subdomain,
          `/help_center${locale}/articles/${safeUrlPathSegment(params.articleId, 'articleId')}`
        )
      },
      method: 'GET',
      headers: zendeskJsonHeaders,
    },

    transformResponse: async (response: Response) => {
      const data = await readZendeskJson(response)
      return {
        success: true,
        output: { article: pickDeclared(data.article, ARTICLE_PROPERTIES), success: true },
      }
    },

    outputs: {
      article: {
        type: 'object',
        description: 'Help Center article',
        properties: ARTICLE_PROPERTIES,
      },
    },
  }
