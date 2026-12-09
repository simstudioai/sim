import type {
  FoundryCancelBuildParams,
  FoundryCancelBuildResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryUrl,
  foundryWritePost,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryCancelBuildTool: ToolConfig<
  FoundryCancelBuildParams,
  FoundryCancelBuildResponse
> = {
  id: 'palantir_foundry_cancel_build',
  name: 'Palantir Foundry Cancel Build',
  description:
    'Ask Foundry to cancel the unfinished jobs in a build. The build stops shortly after, unless it finishes first.',
  version: '1.0.0',
  effect: 'write',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    buildRid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Build RID, from Create Build, Run Schedule, or List Schedule Runs',
    },
  },
  request: {
    ...foundryWritePost,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `/orchestration/builds/${segment(params.buildRid, 'buildRid')}/cancel`
      ),
  },
  transformResponse: async (response) => {
    return { success: true, output: { cancelRequested: response.ok } }
  },
  outputs: {
    cancelRequested: {
      type: 'boolean',
      description: 'Whether Foundry accepted the request; check Get Build for the result',
    },
  },
}
