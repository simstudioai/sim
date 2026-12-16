import { BUILD_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type { FoundryGetBuildParams, FoundryGetBuildResponse } from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapBuild,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetBuildTool: ToolConfig<
  FoundryGetBuildParams,
  FoundryGetBuildResponse
> = {
  id: 'palantir_foundry_get_build',
  name: 'Palantir Foundry Get Build',
  description: 'Get the status of a Foundry build.',
  version: '1.0.0',
  effect: 'read',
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
    ...foundryGet,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `/orchestration/builds/${segment(params.buildRid, 'buildRid')}`
      ),
  },
  transformResponse: async (response) => {
    return { success: true, output: { build: mapBuild(await readRecord(response)) } }
  },
  outputs: {
    build: { type: 'object', description: 'Build', properties: BUILD_PROPERTIES },
  },
}
