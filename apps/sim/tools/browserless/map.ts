import { toStringOrNull } from '@sim/utils/coerce'
import { filterUndefined, toArray, toRecord } from '@sim/utils/object'
import type { BrowserlessMapParams, BrowserlessMapResponse } from '@/tools/browserless/types'
import {
  BROWSERLESS_AUTH_PARAMS,
  BROWSERLESS_OAUTH,
  BROWSERLESS_REDIRECT_POLICY,
  browserlessHeaders,
  browserlessUrl,
  readNumber,
  trimmed,
} from '@/tools/browserless/utils'
import type { ToolConfig } from '@/tools/types'

export const browserlessMapTool: ToolConfig<BrowserlessMapParams, BrowserlessMapResponse> = {
  id: 'browserless_map',
  name: 'Browserless Map',
  description:
    'List the URLs on a website from its sitemap and links, without scraping each page. Useful for picking which pages to scrape or crawl.',
  version: '1.0.0',
  effect: 'read',
  oauth: BROWSERLESS_OAUTH,
  params: {
    ...BROWSERLESS_AUTH_PARAMS,
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The website to map (e.g., "https://docs.example.com")',
    },
    search: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Rank URLs by how well they match this text (e.g., "pricing")',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Most URLs to return, from 1 to 5000',
    },
    sitemap: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Use the sitemap: include (default), skip, or only',
    },
    includeSubdomains: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Include URLs on subdomains. Default: true',
    },
    ignoreQueryParameters: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Treat URLs that differ only by query string as one. Default: true',
    },
    timeout: {
      type: 'number',
      required: false,
      visibility: 'user-only',
      description: 'Maximum milliseconds for the whole request',
    },
  },
  request: {
    url: (params) => browserlessUrl(params, '/map'),
    method: 'POST',
    headers: browserlessHeaders,
    redirectPolicy: () => BROWSERLESS_REDIRECT_POLICY,
    body: (params) => {
      const url = trimmed(params.url)
      if (!url) throw new Error('A URL is required')
      return filterUndefined({
        url,
        search: trimmed(params.search),
        limit: readNumber(params.limit) ?? undefined,
        sitemap: trimmed(params.sitemap),
        includeSubdomains: params.includeSubdomains,
        ignoreQueryParameters: params.ignoreQueryParameters,
        timeout: readNumber(params.timeout) ?? undefined,
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    if (data.success === false) {
      throw new Error(toStringOrNull(data.error) ?? 'Browserless could not map this site')
    }
    const links = toArray(data.links).flatMap((item) => {
      const record = toRecord(item)
      const url = toStringOrNull(record.url)
      return url
        ? [
            {
              url,
              title: toStringOrNull(record.title),
              description: toStringOrNull(record.description),
            },
          ]
        : []
    })
    const coverage = toRecord(data.coverage)
    return {
      success: true,
      output: {
        links,
        count: links.length,
        timedOut: coverage.timedOut === true,
        warning: toStringOrNull(data.warning),
      },
    }
  },
  outputs: {
    links: {
      type: 'array',
      description: 'URLs found on the site',
      items: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Page URL' },
          title: { type: 'string', description: 'Page title, when known', nullable: true },
          description: {
            type: 'string',
            description: 'Page description, when known',
            nullable: true,
          },
        },
      },
    },
    count: { type: 'number', description: 'Number of URLs returned' },
    timedOut: { type: 'boolean', description: 'Whether the map stopped early on its time limit' },
    warning: { type: 'string', description: 'Warning from Browserless, if any', nullable: true },
  },
}
