import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { DEFAULT_EXECUTION_TIMEOUT_MS } from '@/lib/core/execution-limits'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { MAX_DURABLE_LARGE_VALUE_BYTES } from '@/lib/execution/payloads/limits'
import { ErrorExtractorId, extractErrorMessage } from '@/tools/error-extractors'
import type {
  SpicrawlCrawlPage,
  SpicrawlCrawlParams,
  SpicrawlCrawlResponse,
} from '@/tools/spicrawl/types'
import {
  SPICRAWL_API_BASE,
  spicrawlAuthParams,
  spicrawlHeaders,
  spicrawlOAuth,
  spicrawlRenderOptions,
  spicrawlRenderParams,
  spicrawlSiteOptions,
} from '@/tools/spicrawl/utils'
import type { ToolConfig } from '@/tools/types'

/** The fields of `GET /v1/crawl/{id}` that are read. */
interface CrawlState {
  status: string
  counts: { failed: number }
  truncated: boolean
  credits_used: number
  error?: string | null
}

/** The fields of `GET /v1/crawl/{id}/pages` that are read. */
interface CrawlPageList {
  data: {
    url: string
    depth: number
    target_status?: number | null
    content?: string
    metadata?: { title?: string; description?: string }
  }[]
  next_cursor?: string | null
}

const logger = createLogger('SpicrawlCrawlTool')

const DEFAULT_PAGE_LIMIT = 10
const POLL_INTERVAL_MS = 5000
const MAX_POLL_FAILURES = 5
/** Longest wait between retries, long enough for a one-minute rate limit window. */
const MAX_RETRY_DELAY_MS = 60_000
const CANCEL_TIMEOUT_MS = 10_000
/** Room left under the stored value limit for the rest of the output. */
const MAX_CRAWL_PAGES_BYTES = MAX_DURABLE_LARGE_VALUE_BYTES - 64 * 1024

/** `data` is null after a temporary failure, with the delay the API asked for, if any. */
interface CrawlRead<T> {
  data: T | null
  retryAfterMs: number | null
}

/** GETs a crawl resource. A temporary failure is returned, not thrown, so it can be retried. */
async function readCrawl<T>(
  path: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<CrawlRead<T>> {
  const response = await outboundFetch(`${SPICRAWL_API_BASE}/v1/crawl/${path}`, {
    method: 'GET',
    headers: spicrawlHeaders(apiKey),
    signal,
  }).catch(() => null)
  if (!response) return { data: null, retryAfterMs: null }
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel()
    return {
      data: null,
      retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), MAX_RETRY_DELAY_MS),
    }
  }
  const data = await readResponseJsonWithLimit<T>(response, {
    maxBytes: MAX_DURABLE_LARGE_VALUE_BYTES,
    label: 'Spicrawl crawl',
    signal,
  })
  if (!response.ok) {
    throw new Error(
      extractErrorMessage({ status: response.status, data }, ErrorExtractorId.SPICRAWL_ERRORS)
    )
  }
  return { data, retryAfterMs: null }
}

/** {@link readCrawl}, waiting out a bounded run of temporary failures. */
async function readCrawlWithRetry<T>(
  path: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<T> {
  for (let attempt = 1; attempt <= MAX_POLL_FAILURES; attempt++) {
    signal?.throwIfAborted()
    const read = await readCrawl<T>(path, apiKey, signal)
    if (read.data !== null) return read.data
    if (attempt === MAX_POLL_FAILURES) break
    const delayMs = backoffWithJitter(attempt, read.retryAfterMs, {
      baseMs: POLL_INTERVAL_MS,
      maxMs: MAX_RETRY_DELAY_MS,
    })
    await interruptibleSleep(delayMs, signal)
  }
  throw new Error('Spicrawl is temporarily unavailable')
}

/** Stops a crawl nobody is waiting for, so it does not keep spending credits. Best effort. */
async function cancelCrawl(crawlId: string, apiKey: string): Promise<void> {
  try {
    const response = await outboundFetch(
      `${SPICRAWL_API_BASE}/v1/crawl/${encodeURIComponent(crawlId)}/cancel`,
      {
        method: 'POST',
        headers: spicrawlHeaders(apiKey),
        signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS),
      }
    )
    await response.body?.cancel()
  } catch (error) {
    logger.warn('Failed to cancel the Spicrawl crawl', { crawlId, error })
  }
}

export const spicrawlCrawlTool: ToolConfig<SpicrawlCrawlParams, SpicrawlCrawlResponse> = {
  id: 'spicrawl_crawl',
  name: 'Spicrawl Crawl',
  description:
    'Crawl a website from a start URL, wait for the crawl to finish, and return its pages as markdown.',
  version: '1.0.0',
  effect: 'write',
  oauth: spicrawlOAuth,
  errorExtractor: ErrorExtractorId.SPICRAWL_ERRORS,
  params: {
    ...spicrawlAuthParams,
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The start URL of the crawl',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum number of pages. Defaults to 10; the highest value allowed depends on the Spicrawl plan.',
    },
    maxDepth: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How many links to follow from the start URL. Defaults to 3.',
    },
    includePaths: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Path patterns a page must match, e.g. ["/docs/*"]',
    },
    excludePaths: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Path patterns that drop a page, e.g. ["/blog/*"]',
    },
    ...spicrawlRenderParams,
  },
  request: {
    url: `${SPICRAWL_API_BASE}/v1/crawl`,
    method: 'POST',
    headers: (params) => spicrawlHeaders(params.accessToken),
    body: (params) => {
      const scrapeOptions = spicrawlRenderOptions(params)
      return {
        url: params.url.trim(),
        ...spicrawlSiteOptions({ ...params, limit: params.limit || DEFAULT_PAGE_LIMIT }),
        ...(params.maxDepth == null ? {} : { max_depth: Number(params.maxDepth) }),
        ...(Object.keys(scrapeOptions).length ? { scrape_options: scrapeOptions } : {}),
      }
    },
  },
  transformResponse: async (response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        crawlId: data.id,
        status: data.status,
        pages: [],
        failedCount: 0,
        truncated: false,
        creditsUsed: 0,
        crawlError: null,
      },
    }
  },
  // A throw here would leave the empty start result marked successful, so every failure is returned.
  postProcess: async (result, params, _executeTool, context) => {
    if (!result.success) return result
    const signal = context?.signal
    const { crawlId } = result.output
    const id = encodeURIComponent(crawlId)
    let running = true

    try {
      const deadline = Date.now() + DEFAULT_EXECUTION_TIMEOUT_MS
      let crawl = await readCrawlWithRetry<CrawlState>(id, params.accessToken, signal)
      while (crawl.status === 'running') {
        if (Date.now() >= deadline) {
          throw new Error('The crawl did not finish in time and was cancelled')
        }
        await interruptibleSleep(POLL_INTERVAL_MS, signal)
        crawl = await readCrawlWithRetry<CrawlState>(id, params.accessToken, signal)
      }
      running = false

      const pages: SpicrawlCrawlPage[] = []
      let size = 0
      let refused = 0
      let cursor: string | null = null
      let capped = false
      do {
        const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
        const batch: CrawlPageList = await readCrawlWithRetry<CrawlPageList>(
          `${id}/pages?status=done${query}`,
          params.accessToken,
          signal
        )
        for (const page of batch.data) {
          // A 404 or 410 page is fetched and billed, but its body is not content.
          if ((page.target_status ?? 0) >= 400) {
            refused++
            continue
          }
          const entry: SpicrawlCrawlPage = {
            url: page.url,
            depth: page.depth,
            statusCode: page.target_status ?? null,
            markdown: page.content ?? '',
            title: page.metadata?.title ?? null,
            description: page.metadata?.description ?? null,
          }
          // Measured as JSON, because that is how the output is stored.
          size += Buffer.byteLength(JSON.stringify(entry)) + 1
          if (size > MAX_CRAWL_PAGES_BYTES) {
            capped = true
            break
          }
          pages.push(entry)
        }
        cursor = batch.next_cursor ?? null
      } while (cursor && !capped)

      const output = {
        crawlId,
        status: crawl.status,
        pages,
        failedCount: crawl.counts.failed + refused,
        truncated: crawl.truncated || capped,
        creditsUsed: crawl.credits_used,
        crawlError: crawl.error ?? null,
      }
      if (crawl.status !== 'completed') {
        return {
          ...result,
          output,
          success: false,
          error: `Crawl ${crawl.status}${crawl.error ? `: ${crawl.error}` : ''}`,
        }
      }
      if (refused > 0 && pages.length === 0) {
        return {
          ...result,
          output,
          success: false,
          error: 'The crawl returned no pages: the site answered every page with an error',
        }
      }
      return { ...result, output }
    } catch (error) {
      if (running) await cancelCrawl(crawlId, params.accessToken)
      return {
        ...result,
        success: false,
        error: `Spicrawl crawl ${crawlId}: ${getErrorMessage(error, 'Failed to read the crawl')}`,
      }
    }
  },
  outputs: {
    crawlId: { type: 'string', description: 'Spicrawl crawl ID' },
    status: { type: 'string', description: 'Crawl status' },
    pages: {
      type: 'array',
      description: 'Pages that were fetched',
      items: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Page URL' },
          depth: { type: 'number', description: 'Link hops from the start URL' },
          statusCode: {
            type: 'number',
            description: 'HTTP status the site answered with',
            nullable: true,
          },
          markdown: { type: 'string', description: 'Page content as markdown' },
          title: { type: 'string', description: 'Page title', nullable: true },
          description: { type: 'string', description: 'Page meta description', nullable: true },
        },
      },
    },
    failedCount: { type: 'number', description: 'Number of pages that could not be fetched' },
    truncated: {
      type: 'boolean',
      description: 'Whether pages are missing because of the page limit or the output size limit',
    },
    creditsUsed: { type: 'number', description: 'Spicrawl credits charged' },
    crawlError: {
      type: 'string',
      description: 'Why the crawl failed or stopped early',
      nullable: true,
    },
  },
}
