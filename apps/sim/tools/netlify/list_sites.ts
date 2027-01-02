import { toArray } from '@sim/utils/object'
import type { NetlifyListSitesParams, NetlifySitesResponse } from '@/tools/netlify/types'
import {
  mapSite,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_PAGE_PARAMS,
  netlifyHeaders,
  netlifyNextPage,
  netlifyPageQuery,
  netlifyUrl,
  NEXT_PAGE_OUTPUT,
  SITE_PROPERTIES,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyListSitesTool: ToolConfig<NetlifyListSitesParams, NetlifySitesResponse> = {
  id: 'netlify_list_sites',
  name: 'Netlify List Sites',
  description:
    'List Netlify sites (projects) the user can access, or the sites of one team, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    accountSlug: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team slug; when set, lists only that team’s sites',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return sites whose name matches this text',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Which sites to list: all, owner or guest. Ignored when a team slug is set',
    },
    ...NETLIFY_PAGE_PARAMS,
  },
  request: {
    url: (params) => {
      const accountSlug = params.accountSlug?.trim()
      if (accountSlug) {
        return netlifyUrl(`/${safeUrlPathSegment(accountSlug, 'accountSlug')}/sites`, {
          name: params.name?.trim(),
          ...netlifyPageQuery(params),
        })
      }
      return netlifyUrl('/sites', {
        name: params.name?.trim(),
        filter: params.filter?.trim(),
        ...netlifyPageQuery(params),
      })
    },
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = toArray(await response.json())
    return {
      success: true,
      output: { sites: data.map(mapSite), nextPage: netlifyNextPage(response) },
    }
  },
  outputs: {
    sites: {
      type: 'array',
      description: 'Sites',
      items: { type: 'object', properties: SITE_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
