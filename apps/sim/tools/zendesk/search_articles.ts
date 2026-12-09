import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { OutputProperty, ToolConfig } from '@/tools/types'
import {
  ARTICLE_SUMMARY_OUTPUT_PROPERTIES,
  buildZendeskUrl,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  pickDeclared,
  readZendeskJson,
  splitZendeskList,
  ZENDESK_ACCOUNT_PARAMS,
  type ZendeskAccountParams,
  type ZendeskListResponse,
  zendeskJsonHeaders,
  zendeskListOutput,
} from '@/tools/zendesk/types'

const ARTICLE_RESULT_PROPERTIES = {
  ...ARTICLE_SUMMARY_OUTPUT_PROPERTIES,
  snippet: {
    type: 'string',
    description: 'Matching excerpt, with matches inside <em> tags',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

interface ZendeskSearchArticlesParams extends ZendeskAccountParams {
  articleQuery?: string
  articleLocale?: string
  articleCategoryIds?: string
  articleSectionIds?: string
  articleLabels?: string
  perPage?: string
  page?: string
}

/** @see https://developer.zendesk.com/api-reference/help_center/help-center-api/help_center_search/#search-articles */
export const zendeskSearchArticlesTool: ToolConfig<
  ZendeskSearchArticlesParams,
  ZendeskListResponse<'articles'>
> = {
  id: 'zendesk_search_articles',
  name: 'Search Help Center Articles in Zendesk',
  description:
    'Search Help Center articles. Returns matches without their body; use Get Article for the full text',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    articleQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text to search for. Required without a category, section, or label',
    },
    articleLocale: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Help Center locale (e.g., "en-us"). Defaults to the Help Center default language; "*" searches every language',
    },
    articleCategoryIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated category IDs to search in',
    },
    articleSectionIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated section IDs to search in',
    },
    articleLabels: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated labels; an article must have at least one. Professional and Enterprise plans only',
    },
    perPage: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page as a number string (default: "25", max: "100")',
    },
    page: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number for pagination (1-based)',
    },
  },

  request: {
    url: (params) => {
      const query = new URLSearchParams()
      const categories = splitZendeskList(params.articleCategoryIds, 'articleCategoryIds')
      const sections = splitZendeskList(params.articleSectionIds, 'articleSectionIds')
      const labels = splitZendeskList(params.articleLabels, 'articleLabels')
      if (!params.articleQuery && ![categories, sections, labels].some((list) => list.length > 0)) {
        throw new Error('Provide search text, or a category, section, or label')
      }
      if (params.articleQuery) query.append('query', params.articleQuery)
      if (params.articleLocale) query.append('locale', params.articleLocale)
      if (categories.length > 0) query.append('category', categories.join(','))
      if (sections.length > 0) query.append('section', sections.join(','))
      if (labels.length > 0) query.append('label_names', labels.join(','))
      if (params.perPage) query.append('per_page', params.perPage)
      if (params.page) query.append('page', params.page)
      return `${buildZendeskUrl(params.subdomain, '/help_center/articles/search')}?${query}`
    },
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response)
    const records = toArray(data.results).map((record) =>
      pickDeclared(record, ARTICLE_RESULT_PROPERTIES)
    )
    const nextPage = typeof data.next_page === 'string' ? data.next_page : null
    return zendeskListOutput('articles', records, {
      after_cursor: null,
      has_more: nextPage !== null,
      next_page: nextPage,
    })
  },

  outputs: {
    articles: {
      type: 'array',
      description: 'Matching articles, most relevant first',
      items: { type: 'object', properties: ARTICLE_RESULT_PROPERTIES },
    },
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
