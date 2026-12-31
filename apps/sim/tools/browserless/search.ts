import { toStringOrNull } from '@sim/utils/coerce'
import { filterUndefined, toArray, toRecord } from '@sim/utils/object'
import type {
  BrowserlessSearchParams,
  BrowserlessSearchResponse,
  BrowserlessSearchResult,
} from '@/tools/browserless/types'
import {
  BROWSERLESS_AUTH_PARAMS,
  BROWSERLESS_OAUTH,
  BROWSERLESS_REDIRECT_POLICY,
  browserlessHeaders,
  browserlessUrl,
  readNumber,
  readStringArray,
  splitList,
  trimmed,
} from '@/tools/browserless/utils'
import type { OutputProperty, ToolConfig } from '@/tools/types'

const SEARCH_RESULT_PROPERTIES = {
  title: { type: 'string', description: 'Result title', nullable: true },
  url: { type: 'string', description: 'Result URL', nullable: true },
  description: { type: 'string', description: 'Result snippet', nullable: true },
  position: { type: 'number', description: 'Rank in the results', nullable: true },
  date: { type: 'string', description: 'Publish date, for news results', nullable: true },
  imageUrl: { type: 'string', description: 'Image URL, for image results', nullable: true },
  markdown: {
    type: 'string',
    description: 'Page content as markdown, when scraping was requested',
    nullable: true,
  },
  html: {
    type: 'string',
    description: 'Page HTML, when scraping was requested',
    nullable: true,
  },
  links: {
    type: 'array',
    description: 'Links on the page, when scraping was requested',
    items: { type: 'string' },
  },
  screenshot: {
    type: 'string',
    description: 'Base64 screenshot of the result page, when the screenshot format was requested',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

function mapResults(value: unknown): BrowserlessSearchResult[] {
  return toArray(value).map((item) => {
    const record = toRecord(item)
    return {
      title: toStringOrNull(record.title),
      url: toStringOrNull(record.url),
      description: toStringOrNull(record.description),
      position: readNumber(record.position),
      date: toStringOrNull(record.date),
      imageUrl: toStringOrNull(record.imageUrl),
      markdown: toStringOrNull(record.markdown),
      html: toStringOrNull(record.html),
      links: readStringArray(record.links),
      screenshot: toStringOrNull(record.screenshot),
    }
  })
}

export const browserlessSearchTool: ToolConfig<BrowserlessSearchParams, BrowserlessSearchResponse> =
  {
    id: 'browserless_search',
    name: 'Browserless Search',
    description:
      'Search the web with Browserless and get ranked results from the web, news, or images. Can also scrape each result page into markdown or HTML in the same call.',
    version: '1.0.0',
    effect: 'read',
    oauth: BROWSERLESS_OAUTH,
    params: {
      ...BROWSERLESS_AUTH_PARAMS,
      query: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'What to search for, up to 500 characters (e.g., "headless chrome pricing")',
      },
      limit: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Results per source. Default: 10. The highest value allowed depends on the Browserless plan.',
      },
      sources: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Comma-separated sources: web, news, images. Default: web',
      },
      categories: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Comma-separated categories to narrow to: github, research, pdf',
      },
      tbs: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only results from the past day, week, month, or year',
      },
      lang: {
        type: 'string',
        required: false,
        visibility: 'user-only',
        description: 'Language code for results (e.g., "en")',
      },
      country: {
        type: 'string',
        required: false,
        visibility: 'user-only',
        description: 'Country code for results (e.g., "us")',
      },
      location: {
        type: 'string',
        required: false,
        visibility: 'user-only',
        description: 'Place to search from (e.g., "Toronto, Ontario, Canada")',
      },
      scrapeFormats: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Comma-separated formats to scrape each result page into: markdown, html, links, screenshot. Leave empty for results only.',
      },
      onlyMainContent: {
        type: 'boolean',
        required: false,
        visibility: 'user-only',
        description: 'When scraping results, drop navigation, headers, and footers',
      },
      timeout: {
        type: 'number',
        required: false,
        visibility: 'user-only',
        description: 'Maximum milliseconds for the whole request',
      },
    },
    request: {
      url: (params) => browserlessUrl(params, '/search'),
      method: 'POST',
      headers: browserlessHeaders,
      redirectPolicy: () => BROWSERLESS_REDIRECT_POLICY,
      body: (params) => {
        const query = trimmed(params.query)
        if (!query) throw new Error('A search query is required')
        const scrapeFormats = splitList(params.scrapeFormats)
        return filterUndefined({
          query,
          limit: readNumber(params.limit) ?? undefined,
          sources: splitList(params.sources),
          categories: splitList(params.categories),
          tbs: trimmed(params.tbs),
          lang: trimmed(params.lang),
          country: trimmed(params.country),
          location: trimmed(params.location),
          timeout: readNumber(params.timeout) ?? undefined,
          scrapeOptions: scrapeFormats
            ? filterUndefined({ formats: scrapeFormats, onlyMainContent: params.onlyMainContent })
            : undefined,
        })
      },
    },
    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      const errorCode = toStringOrNull(data.errorCode)
      if (data.success === false && errorCode !== 'no_results') {
        throw new Error(toStringOrNull(data.error) ?? 'Browserless search failed')
      }
      const results = toRecord(data.data)
      return {
        success: true,
        output: {
          web: mapResults(results.web),
          news: mapResults(results.news),
          images: mapResults(results.images),
          totalResults: readNumber(data.totalResults) ?? 0,
          errorCode,
        },
      }
    },
    outputs: {
      web: {
        type: 'array',
        description: 'Web results',
        items: { type: 'object', properties: SEARCH_RESULT_PROPERTIES },
      },
      news: {
        type: 'array',
        description: 'News results',
        items: { type: 'object', properties: SEARCH_RESULT_PROPERTIES },
      },
      images: {
        type: 'array',
        description: 'Image results',
        items: { type: 'object', properties: SEARCH_RESULT_PROPERTIES },
      },
      totalResults: { type: 'number', description: 'Number of results returned' },
      errorCode: {
        type: 'string',
        description: 'no_results when nothing matched, otherwise empty',
        nullable: true,
      },
    },
  }
