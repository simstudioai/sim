import { BUILD_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryCreateBuildParams,
  FoundryCreateBuildResponse,
} from '@/tools/palantir_foundry/types'
import {
  branchNameParam,
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryUrl,
  foundryWritePost,
  mapBuild,
  readRecord,
  requiredNames,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryCreateBuildTool: ToolConfig<
  FoundryCreateBuildParams,
  FoundryCreateBuildResponse
> = {
  id: 'palantir_foundry_create_build',
  name: 'Palantir Foundry Create Build',
  description: 'Build one or more Foundry datasets now.',
  version: '1.0.0',
  effect: 'write',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    datasetRids: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated RIDs of the datasets to build',
    },
    branchName: branchNameParam,
    forceBuild: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Build even when the datasets are up to date (default false)',
    },
  },
  request: {
    ...foundryWritePost,
    url: (params) => foundryUrl(params.instanceUrl, '/orchestration/builds/create'),
    body: (params) => ({
      target: { type: 'manual', targetRids: requiredNames(params.datasetRids, 'datasetRids') },
      branchName: params.branchName?.trim() || undefined,
      fallbackBranches: [],
      forceBuild: params.forceBuild === true,
    }),
  },
  transformResponse: async (response) => {
    return { success: true, output: { build: mapBuild(await readRecord(response)) } }
  },
  outputs: {
    build: { type: 'object', description: 'Build', properties: BUILD_PROPERTIES },
  },
}
