import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BrowserlessCrawlSummary,
  BrowserlessListCrawlsParams,
  BrowserlessListCrawlsResponse,
} from '@/tools/browserless/types'
import {
  BROWSERLESS_AUTH_PARAMS,
  BROWSERLESS_CRAWL_SUMMARY_PROPERTIES,
  BROWSERLESS_OAUTH,
  BROWSERLESS_REDIRECT_POLICY,
  browserlessHeaders,
  browserlessUrl,
  readNumber,
  trimmed,
} from '@/tools/browserless/utils'
import type { ToolConfig } from '@/tools/types'

export const browserlessListCrawlsTool: ToolConfig<
  BrowserlessListCrawlsParams,
  BrowserlessListCrawlsResponse
> = {
  id: 'browserless_list_crawls',
  name: 'Browserless List Crawls',
  description: 'List recent Browserless crawls with their status and page counts.',
  version: '1.0.0',
  effect: 'read',
  oauth: BROWSERLESS_OAUTH,
  params: {
    ...BROWSERLESS_AUTH_PARAMS,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Crawls per page, from 1 to 100. Default: 20',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextCursor from the previous call, for the next page',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only crawls with this status: in-progress, completed, failed, or cancelled',
    },
  },
  request: {
    url: (params) => {
      const query = new URLSearchParams()
      const limit = readNumber(params.limit)
      if (limit !== null) query.set('limit', String(limit))
      const cursor = trimmed(params.cursor)
      if (cursor) query.set('cursor', cursor)
      const status = trimmed(params.status)
      if (status) query.set('status', status)
      const search = query.toString()
      return browserlessUrl(params, search ? `/crawl?${search}` : '/crawl')
    },
    method: 'GET',
    headers: browserlessHeaders,
    redirectPolicy: () => BROWSERLESS_REDIRECT_POLICY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    const crawls = toArray(data.crawls).flatMap((item): BrowserlessCrawlSummary[] => {
      const record = toRecord(item)
      const id = toStringOrNull(record.id)
      if (!id) return []
      return [
        {
          id,
          url: toStringOrNull(record.url) ?? '',
          status: toStringOrNull(record.status) ?? 'unknown',
          total: readNumber(record.total) ?? 0,
          completed: readNumber(record.completed) ?? 0,
          createdAt: toStringOrNull(record.createdAt),
          completedAt: toStringOrNull(record.completedAt),
        },
      ]
    })
    return { success: true, output: { crawls, nextCursor: toStringOrNull(data.nextCursor) } }
  },
  outputs: {
    crawls: {
      type: 'array',
      description: 'Crawls, newest first',
      items: { type: 'object', properties: BROWSERLESS_CRAWL_SUMMARY_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page; empty when there are no more',
      nullable: true,
    },
  },
}
