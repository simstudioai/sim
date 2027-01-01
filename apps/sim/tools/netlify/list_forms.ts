import { toArray } from '@sim/utils/object'
import type { NetlifyFormsResponse, NetlifySiteIdParams } from '@/tools/netlify/types'
import {
  FORM_PROPERTIES,
  mapForm,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyListFormsTool: ToolConfig<NetlifySiteIdParams, NetlifyFormsResponse> = {
  id: 'netlify_list_forms',
  name: 'Netlify List Forms',
  description:
    'List the forms Netlify detected on a site, with their fields and submission counts.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_SITE_ID_PARAM },
  request: {
    url: (params) => netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/forms`),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = toArray(await response.json())
    return { success: true, output: { forms: data.map(mapForm) } }
  },
  outputs: {
    forms: {
      type: 'array',
      description: 'Forms',
      items: { type: 'object', properties: FORM_PROPERTIES },
    },
  },
}
