import type { NetlifyBuildHookIdParams, NetlifyDeletedResponse } from '@/tools/netlify/types'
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

export const netlifyDeleteBuildHookTool: ToolConfig<
  NetlifyBuildHookIdParams,
  NetlifyDeletedResponse
> = {
  id: 'netlify_delete_build_hook',
  name: 'Netlify Delete Build Hook',
  description: 'Delete a build hook so its URL no longer starts builds.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    ...NETLIFY_SITE_ID_PARAM,
    buildHookId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Build hook ID',
    },
  },
  request: {
    url: (params) =>
      netlifyUrl(
        `/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/build_hooks/${safeUrlPathSegment(params.buildHookId, 'buildHookId')}`
      ),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the build hook was deleted' },
  },
}
