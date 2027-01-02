import type { NetlifyRollbackResponse, NetlifySiteIdParams } from '@/tools/netlify/types'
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

export const netlifyRollbackDeployTool: ToolConfig<NetlifySiteIdParams, NetlifyRollbackResponse> = {
  id: 'netlify_rollback_deploy',
  name: 'Netlify Roll Back Deploy',
  description:
    'Roll a site’s production deploy back to the deploy it replaced. Does nothing when the current production deploy has nothing to roll back to.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_SITE_ID_PARAM },
  request: {
    url: (params) => netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/rollback`),
    method: 'PUT',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { rolledBack: true } }),
  outputs: {
    rolledBack: { type: 'boolean', description: 'Whether Netlify accepted the rollback' },
  },
}
