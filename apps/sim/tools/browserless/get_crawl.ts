import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type {
  BrowserlessCrawlPage,
  BrowserlessGetCrawlParams,
  BrowserlessGetCrawlResponse,
} from '@/tools/browserless/types'
import {
  BROWSERLESS_AUTH_PARAMS,
  BROWSERLESS_OAUTH,
  BROWSERLESS_PAGE_METADATA_PROPERTIES,
  BROWSERLESS_REDIRECT_POLICY,
  browserlessHeaders,
  browserlessUrl,
  mapPageMetadata,
  readNumber,
} from '@/tools/browserless/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Reads the `skip` offset from the `next` URL Browserless returns for the following page. */
function nextSkip(next: unknown): number | null {
  const value = toStringOrNull(next)
  if (!value) return null
  const match = /[?&]skip=(\d+)/.exec(value)
  return match ? Number(match[1]) : null
}

function mapPage(value: unknown): BrowserlessCrawlPage {
  const record = toRecord(value)
  const metadata = toRecordOrNull(record.metadata)
  const base = mapPageMetadata(metadata)
  return {
    status: toStringOrNull(record.status),
    contentUrl: toStringOrNull(record.contentUrl),
    metadata:
      base && metadata
        ? {
            ...base,
            scrapedAt: toStringOrNull(metadata.scrapedAt),
            error: toStringOrNull(metadata.error),
          }
        : null,
  }
}

export const browserlessGetCrawlTool: ToolConfig<
  BrowserlessGetCrawlParams,
  BrowserlessGetCrawlResponse
> = {
  id: 'browserless_get_crawl',
  name: 'Browserless Get Crawl',
  description:
    "Read a Browserless crawl's progress and its pages. Each page has a short-lived link to its scraped content.",
  version: '1.0.0',
  effect: 'read',
  oauth: BROWSERLESS_OAUTH,
  params: {
    ...BROWSERLESS_AUTH_PARAMS,
    crawlId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Crawl ID returned by Start Crawl or List Crawls',
    },
    skip: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pages to skip, for reading the next batch (use nextSkip from the last call)',
    },
  },
  request: {
    url: (params) => {
      const url = browserlessUrl(
        params,
        `/crawl/${safeUrlPathSegment(params.crawlId.trim(), 'crawlId')}`
      )
      const skip = readNumber(params.skip)
      return skip === null ? url : `${url}?skip=${encodeURIComponent(String(skip))}`
    },
    method: 'GET',
    headers: browserlessHeaders,
    redirectPolicy: () => BROWSERLESS_REDIRECT_POLICY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        status: toStringOrNull(data.status) ?? 'unknown',
        total: readNumber(data.total) ?? 0,
        completed: readNumber(data.completed) ?? 0,
        failed: readNumber(data.failed) ?? 0,
        expiresAt: toStringOrNull(data.expiresAt),
        nextSkip: nextSkip(data.next),
        pages: toArray(data.data).map(mapPage),
      },
    }
  },
  outputs: {
    status: {
      type: 'string',
      description: 'Crawl status: in-progress, completed, failed, or cancelled',
    },
    total: { type: 'number', description: 'Pages found so far' },
    completed: { type: 'number', description: 'Pages scraped so far' },
    failed: { type: 'number', description: 'Pages that failed' },
    expiresAt: {
      type: 'string',
      description: 'When the crawl results expire',
      nullable: true,
    },
    nextSkip: {
      type: 'number',
      description: 'Skip value for the next batch of pages; empty when there are no more',
      nullable: true,
    },
    pages: {
      type: 'array',
      description: 'Crawled pages in this batch',
      items: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'Page status', nullable: true },
          contentUrl: {
            type: 'string',
            description: 'Link to the scraped content; it expires after about an hour',
            nullable: true,
          },
          metadata: {
            type: 'object',
            description: 'Page metadata',
            nullable: true,
            properties: {
              ...BROWSERLESS_PAGE_METADATA_PROPERTIES,
              scrapedAt: {
                type: 'string',
                description: 'When the page was scraped',
                nullable: true,
              },
              error: { type: 'string', description: 'Why the page failed', nullable: true },
            },
          },
        },
      },
    },
  },
}
