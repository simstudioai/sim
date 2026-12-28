import { ErrorExtractorId } from '@/tools/error-extractors'
import type { SpicrawlScrapeParams, SpicrawlScrapeResponse } from '@/tools/spicrawl/types'
import {
  SPICRAWL_API_BASE,
  spicrawlAuthParams,
  spicrawlHeaders,
  spicrawlOAuth,
  spicrawlRenderOptions,
  spicrawlRenderParams,
} from '@/tools/spicrawl/utils'
import type { ToolConfig } from '@/tools/types'

export const spicrawlScrapeTool: ToolConfig<SpicrawlScrapeParams, SpicrawlScrapeResponse> = {
  id: 'spicrawl_scrape',
  name: 'Spicrawl Scrape',
  description: 'Fetch one URL with Spicrawl and return the page as markdown.',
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
      description: 'The http or https URL to scrape',
    },
    ...spicrawlRenderParams,
  },
  request: {
    url: `${SPICRAWL_API_BASE}/v1/scrape`,
    method: 'POST',
    headers: (params) => spicrawlHeaders(params.accessToken),
    body: (params) => ({
      url: params.url.trim(),
      response_format: 'json',
      ...spicrawlRenderOptions(params),
    }),
  },
  transformResponse: async (response) => {
    const data = await response.json()
    const output = {
      markdown: data.content,
      url: data.url,
      finalUrl: data.final_url || null,
      statusCode: data.status,
      truncated: data.truncated,
      creditsUsed: data.credits,
      warnings: data.warnings ?? [],
    }
    // The API answers 200 when the site blocked or failed the request: that body is not the page.
    if (data.status >= 400) {
      return {
        success: false,
        output: { ...output, markdown: '' },
        error: `The site answered with HTTP ${data.status}, so the page content was not returned`,
      }
    }
    return { success: true, output }
  },
  outputs: {
    markdown: { type: 'string', description: 'Page content as markdown' },
    url: { type: 'string', description: 'The requested URL' },
    finalUrl: { type: 'string', description: 'URL after redirects', nullable: true },
    statusCode: { type: 'number', description: 'HTTP status the site answered with' },
    truncated: {
      type: 'boolean',
      description: 'Whether the page exceeded the size limit and was cut',
    },
    creditsUsed: { type: 'number', description: 'Spicrawl credits charged' },
    warnings: {
      type: 'array',
      description: 'Warnings about how the page was fetched',
      items: { type: 'string', description: 'Warning message' },
    },
  },
}
