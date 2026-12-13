import { toStringOrNull } from '@sim/utils/coerce'
import { filterUndefined, toRecord } from '@sim/utils/object'
import type {
  BrowserlessStartCrawlParams,
  BrowserlessStartCrawlResponse,
} from '@/tools/browserless/types'
import {
  BROWSERLESS_AUTH_PARAMS,
  BROWSERLESS_OAUTH,
  BROWSERLESS_REDIRECT_POLICY,
  browserlessHeaders,
  browserlessUrl,
  readNumber,
  splitLines,
  splitList,
  trimmed,
} from '@/tools/browserless/utils'
import type { ToolConfig } from '@/tools/types'

export const browserlessStartCrawlTool: ToolConfig<
  BrowserlessStartCrawlParams,
  BrowserlessStartCrawlResponse
> = {
  id: 'browserless_start_crawl',
  name: 'Browserless Start Crawl',
  description:
    'Start a Browserless crawl that follows links from a URL and scrapes every page it reaches. Returns a crawl ID right away; use Get Crawl to read progress and results.',
  version: '1.0.0',
  effect: 'write',
  oauth: BROWSERLESS_OAUTH,
  params: {
    ...BROWSERLESS_AUTH_PARAMS,
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Where the crawl starts (e.g., "https://docs.example.com")',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Most pages to crawl. Default: 100',
    },
    maxDepth: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How many links deep to follow, from 0 to 20. Default: 5',
    },
    includePaths: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Regex patterns, one per line; only matching paths are crawled (e.g., "/blog/.*")',
    },
    excludePaths: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Regex patterns, one per line, of paths to skip (e.g., "/tag/.*")',
    },
    allowSubdomains: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Follow links to subdomains of the starting site',
    },
    allowExternalLinks: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Follow links to other websites',
    },
    sitemap: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Use the sitemap: auto (default), force, or skip',
    },
    delay: {
      type: 'number',
      required: false,
      visibility: 'user-only',
      description: 'Milliseconds to wait between pages',
    },
    scrapeFormats: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated formats for each page: markdown, html, rawText. Default: markdown',
    },
    onlyMainContent: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Drop navigation, headers, and footers from each page. Default: true',
    },
    webhookUrl: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'HTTPS endpoint Browserless notifies as the crawl progresses',
    },
  },
  request: {
    url: (params) => browserlessUrl(params, '/crawl'),
    method: 'POST',
    headers: browserlessHeaders,
    redirectPolicy: () => BROWSERLESS_REDIRECT_POLICY,
    body: (params) => {
      const url = trimmed(params.url)
      if (!url) throw new Error('A URL is required')
      const scrapeFormats = splitList(params.scrapeFormats)
      const webhookUrl = trimmed(params.webhookUrl)
      return filterUndefined({
        url,
        limit: readNumber(params.limit) ?? undefined,
        maxDepth: readNumber(params.maxDepth) ?? undefined,
        includePaths: splitLines(params.includePaths),
        excludePaths: splitLines(params.excludePaths),
        allowSubdomains: params.allowSubdomains,
        allowExternalLinks: params.allowExternalLinks,
        sitemap: trimmed(params.sitemap),
        delay: readNumber(params.delay) ?? undefined,
        scrapeOptions:
          scrapeFormats || params.onlyMainContent !== undefined
            ? filterUndefined({ formats: scrapeFormats, onlyMainContent: params.onlyMainContent })
            : undefined,
        webhook: webhookUrl ? { url: webhookUrl } : undefined,
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    const id = toStringOrNull(data.id)
    if (data.success === false || !id) {
      throw new Error(
        toStringOrNull(data.message) ??
          toStringOrNull(data.error) ??
          'Browserless did not start the crawl'
      )
    }
    return { success: true, output: { id, url: toStringOrNull(data.url) } }
  },
  outputs: {
    id: { type: 'string', description: 'Crawl ID to pass to Get Crawl' },
    url: { type: 'string', description: 'Starting URL', nullable: true },
  },
}
