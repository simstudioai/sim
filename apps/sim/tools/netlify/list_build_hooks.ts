import { toArray } from '@sim/utils/object'
import type { NetlifyBuildHooksResponse, NetlifySiteIdParams } from '@/tools/netlify/types'
import {
  BUILD_HOOK_PROPERTIES,
  mapBuildHook,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyListBuildHooksTool: ToolConfig<NetlifySiteIdParams, NetlifyBuildHooksResponse> =
  {
    id: 'netlify_list_build_hooks',
    name: 'Netlify List Build Hooks',
    description: 'List a Netlify site’s build hooks and the URLs that trigger them.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: NETLIFY_ERROR_EXTRACTOR,
    oauth: NETLIFY_OAUTH,
    params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_SITE_ID_PARAM },
    request: {
      url: (params) =>
        netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/build_hooks`),
      method: 'GET',
      headers: (params) => netlifyHeaders(params.accessToken),
    },
    transformResponse: async (response) => {
      const data = toArray(await response.json())
      return { success: true, output: { buildHooks: data.map(mapBuildHook) } }
    },
    outputs: {
      buildHooks: {
        type: 'array',
        description: 'Build hooks',
        items: { type: 'object', properties: BUILD_HOOK_PROPERTIES },
      },
    },
  }
