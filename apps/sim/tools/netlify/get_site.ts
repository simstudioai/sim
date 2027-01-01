import type { NetlifySiteIdParams, NetlifySiteResponse } from '@/tools/netlify/types'
import {
  mapSite,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
  SITE_PROPERTIES,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyGetSiteTool: ToolConfig<NetlifySiteIdParams, NetlifySiteResponse> = {
  id: 'netlify_get_site',
  name: 'Netlify Get Site',
  description: 'Get a Netlify site (project), including its published deploy and build settings.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_SITE_ID_PARAM },
  request: {
    url: (params) => netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}`),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { site: mapSite(data) } }
  },
  outputs: {
    site: { type: 'json', description: 'Site', properties: SITE_PROPERTIES },
  },
}
