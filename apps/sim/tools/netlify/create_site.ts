import { toBooleanFromInput } from '@sim/utils/coerce'
import type { NetlifyCreateSiteParams, NetlifySiteResponse } from '@/tools/netlify/types'
import {
  buildSiteBody,
  mapSite,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_SETTINGS_PARAMS,
  netlifyHeaders,
  netlifyUrl,
  SITE_PROPERTIES,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyCreateSiteTool: ToolConfig<NetlifyCreateSiteParams, NetlifySiteResponse> = {
  id: 'netlify_create_site',
  name: 'Netlify Create Site',
  description:
    'Create a Netlify site (project), optionally in a specific team and linked to a Git repository.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    accountSlug: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team slug to create the site in',
    },
    ...NETLIFY_SITE_SETTINGS_PARAMS,
    configureDns: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Create DNS records for the custom domain in Netlify DNS',
    },
  },
  request: {
    url: (params) => {
      const accountSlug = params.accountSlug?.trim()
      const query = { configure_dns: toBooleanFromInput(params.configureDns) }
      return accountSlug
        ? netlifyUrl(`/${safeUrlPathSegment(accountSlug, 'accountSlug')}/sites`, query)
        : netlifyUrl('/sites', query)
    },
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken, true),
    body: (params) => buildSiteBody(params),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { site: mapSite(data) } }
  },
  outputs: {
    site: { type: 'json', description: 'Created site', properties: SITE_PROPERTIES },
  },
}
