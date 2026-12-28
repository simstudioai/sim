import { ErrorExtractorId } from '@/tools/error-extractors'
import type { SpicrawlMapParams, SpicrawlMapResponse } from '@/tools/spicrawl/types'
import {
  SPICRAWL_API_BASE,
  spicrawlAuthParams,
  spicrawlHeaders,
  spicrawlOAuth,
  spicrawlSiteOptions,
} from '@/tools/spicrawl/utils'
import type { ToolConfig } from '@/tools/types'

export const spicrawlMapTool: ToolConfig<SpicrawlMapParams, SpicrawlMapResponse> = {
  id: 'spicrawl_map',
  name: 'Spicrawl Map',
  description:
    'List the URLs of a website from its sitemaps and start page, without fetching their content.',
  version: '1.0.0',
  effect: 'read',
  oauth: spicrawlOAuth,
  errorExtractor: ErrorExtractorId.SPICRAWL_ERRORS,
  params: {
    ...spicrawlAuthParams,
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The start URL of the site',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of URLs to return. Defaults to 1000.',
    },
    includePaths: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Path patterns a URL must match, e.g. ["/docs/*"]',
    },
    excludePaths: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Path patterns that drop a URL, e.g. ["/blog/*"]',
    },
  },
  request: {
    url: `${SPICRAWL_API_BASE}/v1/map`,
    method: 'POST',
    headers: (params) => spicrawlHeaders(params.accessToken),
    body: (params) => ({ url: params.url.trim(), ...spicrawlSiteOptions(params) }),
  },
  transformResponse: async (response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        links: data.links.map((link: { url: string }) => link.url),
        total: data.total,
        truncated: data.truncated,
        complete: data.complete,
        creditsUsed: data.credits_charged,
      },
    }
  },
  outputs: {
    links: {
      type: 'array',
      description: 'URLs found on the site, the start URL first',
      items: { type: 'string', description: 'URL' },
    },
    total: {
      type: 'number',
      description: 'Number of URLs that matched, which can be more than the number returned',
    },
    truncated: { type: 'boolean', description: 'Whether more URLs matched than the limit allows' },
    complete: { type: 'boolean', description: 'Whether every sitemap of the site was read' },
    creditsUsed: { type: 'number', description: 'Spicrawl credits charged' },
  },
}
