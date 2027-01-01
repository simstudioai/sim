import type { NetlifyDeletedResponse, NetlifySiteIdParams } from '@/tools/netlify/types'
import {
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyDeleteSiteTool: ToolConfig<NetlifySiteIdParams, NetlifyDeletedResponse> = {
  id: 'netlify_delete_site',
  name: 'Netlify Delete Site',
  description: 'Permanently delete a Netlify site (project) and all of its deploys.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_SITE_ID_PARAM },
  request: {
    url: (params) => netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}`),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the site was deleted' },
  },
}
