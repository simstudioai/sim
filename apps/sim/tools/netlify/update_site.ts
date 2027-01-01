import type { NetlifySiteResponse, NetlifyUpdateSiteParams } from '@/tools/netlify/types'
import {
  buildSiteBody,
  mapSite,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  NETLIFY_SITE_SETTINGS_PARAMS,
  netlifyHeaders,
  netlifyUrl,
  SITE_PROPERTIES,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyUpdateSiteTool: ToolConfig<NetlifyUpdateSiteParams, NetlifySiteResponse> = {
  id: 'netlify_update_site',
  name: 'Netlify Update Site',
  description:
    'Update a Netlify site’s name, custom domain, domain aliases, password, HTTPS redirect, or linked repository. Only the fields you set change.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_SITE_ID_PARAM, ...NETLIFY_SITE_SETTINGS_PARAMS },
  request: {
    url: (params) => netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}`),
    method: 'PATCH',
    headers: (params) => netlifyHeaders(params.accessToken, true),
    body: (params) => {
      const body = buildSiteBody(params)
      if (Object.keys(body).length === 0) {
        throw new Error('Set at least one site setting to update')
      }
      return body
    },
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { site: mapSite(data) } }
  },
  outputs: {
    site: { type: 'json', description: 'Updated site', properties: SITE_PROPERTIES },
  },
}
