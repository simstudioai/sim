import type { NetlifyBuildHookResponse, NetlifyCreateBuildHookParams } from '@/tools/netlify/types'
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

export const netlifyCreateBuildHookTool: ToolConfig<
  NetlifyCreateBuildHookParams,
  NetlifyBuildHookResponse
> = {
  id: 'netlify_create_build_hook',
  name: 'Netlify Create Build Hook',
  description:
    'Create a build hook: a URL that starts a build of the chosen branch whenever it receives a POST request.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    ...NETLIFY_SITE_ID_PARAM,
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the build hook',
    },
    branch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Branch the hook builds',
    },
  },
  request: {
    url: (params) =>
      netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/build_hooks`),
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken, true),
    body: (params) => ({
      title: params.title.trim(),
      ...(params.branch?.trim() ? { branch: params.branch.trim() } : {}),
    }),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { buildHook: mapBuildHook(data) } }
  },
  outputs: {
    buildHook: {
      type: 'json',
      description: 'Created build hook',
      properties: BUILD_HOOK_PROPERTIES,
    },
  },
}
