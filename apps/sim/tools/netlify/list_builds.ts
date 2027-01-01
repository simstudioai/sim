import { toArray } from '@sim/utils/object'
import type { NetlifyBuildsResponse, NetlifyListBuildsParams } from '@/tools/netlify/types'
import {
  BUILD_PROPERTIES,
  mapBuild,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_PAGE_PARAMS,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyNextPage,
  netlifyPageQuery,
  netlifyUrl,
  NEXT_PAGE_OUTPUT,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyListBuildsTool: ToolConfig<NetlifyListBuildsParams, NetlifyBuildsResponse> = {
  id: 'netlify_list_builds',
  name: 'Netlify List Builds',
  description: 'List a Netlify site’s builds one page at a time, optionally for one commit.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    ...NETLIFY_SITE_ID_PARAM,
    sha: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only return builds of this full commit SHA (abbreviated SHAs are not supported)',
    },
    ...NETLIFY_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/builds`, {
        sha: params.sha?.trim(),
        ...netlifyPageQuery(params),
      }),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = toArray(await response.json())
    return {
      success: true,
      output: { builds: data.map(mapBuild), nextPage: netlifyNextPage(response) },
    }
  },
  outputs: {
    builds: {
      type: 'array',
      description: 'Builds',
      items: { type: 'object', properties: BUILD_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
