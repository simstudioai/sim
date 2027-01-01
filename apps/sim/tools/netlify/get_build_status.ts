import { toArray } from '@sim/utils/object'
import type { NetlifyAccountIdParams, NetlifyBuildStatusResponse } from '@/tools/netlify/types'
import {
  BUILD_STATUS_PROPERTIES,
  mapBuildStatus,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyGetBuildStatusTool: ToolConfig<
  NetlifyAccountIdParams,
  NetlifyBuildStatusResponse
> = {
  id: 'netlify_get_build_status',
  name: 'Netlify Get Team Build Status',
  description:
    'Get a team’s running, waiting, and queued build counts and its build minutes usage.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    accountId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Team (account) ID',
    },
  },
  request: {
    url: (params) =>
      netlifyUrl(`/${safeUrlPathSegment(params.accountId, 'accountId')}/builds/status`),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = toArray(await response.json())
    return { success: true, output: { buildStatus: data.map(mapBuildStatus) } }
  },
  outputs: {
    buildStatus: {
      type: 'array',
      description: 'Build status entries for the team',
      items: { type: 'object', properties: BUILD_STATUS_PROPERTIES },
    },
  },
}
