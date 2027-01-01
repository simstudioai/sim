import type { NetlifyPurgeCacheParams, NetlifyPurgeCacheResponse } from '@/tools/netlify/types'
import {
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
  parseStringList,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'

export const netlifyPurgeCacheTool: ToolConfig<NetlifyPurgeCacheParams, NetlifyPurgeCacheResponse> =
  {
    id: 'netlify_purge_cache',
    name: 'Netlify Purge Cache',
    description:
      'Purge a site’s cached content from Netlify’s CDN, either everything or only responses with the given cache tags. The purge is queued and spreads across the CDN asynchronously.',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: NETLIFY_ERROR_EXTRACTOR,
    oauth: NETLIFY_OAUTH,
    params: {
      ...NETLIFY_AUTH_PARAMS,
      siteId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Site (project) ID',
      },
      cacheTags: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Cache tags to purge, as a JSON array or comma-separated list; omit to purge the whole site',
      },
    },
    request: {
      url: () => netlifyUrl('/purge'),
      method: 'POST',
      headers: (params) => netlifyHeaders(params.accessToken, true),
      body: (params) => {
        const cacheTags = parseStringList(params.cacheTags, 'cacheTags')
        if (cacheTags?.length === 0) {
          throw new Error('cacheTags has no tags; leave it blank to purge the whole site')
        }
        return {
          site_id: params.siteId.trim(),
          ...(cacheTags ? { cache_tags: cacheTags } : {}),
        }
      },
    },
    transformResponse: async () => ({ success: true, output: { purged: true } }),
    outputs: {
      purged: { type: 'boolean', description: 'Whether the purge was queued' },
    },
  }
