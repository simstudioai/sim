import type { NetlifyBuildResponse, NetlifyGetBuildParams } from '@/tools/netlify/types'
import {
  BUILD_PROPERTIES,
  mapBuild,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyGetBuildTool: ToolConfig<NetlifyGetBuildParams, NetlifyBuildResponse> = {
  id: 'netlify_get_build',
  name: 'Netlify Get Build',
  description: 'Get a Netlify build by its ID to check whether it finished or failed.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    buildId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Build ID' },
  },
  request: {
    url: (params) => netlifyUrl(`/builds/${safeUrlPathSegment(params.buildId, 'buildId')}`),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { build: mapBuild(data) } }
  },
  outputs: {
    build: { type: 'json', description: 'Build', properties: BUILD_PROPERTIES },
  },
}
