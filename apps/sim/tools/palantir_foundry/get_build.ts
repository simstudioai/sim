import { toStringOrNull } from '@sim/utils/coerce'
import type { FoundryGetBuildParams, FoundryGetBuildResponse } from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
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
      description: 'Build RID, from Run Schedule or List Schedule Runs',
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
    const row = await readRecord(response)
    return {
      success: true,
      output: {
        build: {
          rid: toStringOrNull(row.rid),
          status: toStringOrNull(row.status),
          branchName: toStringOrNull(row.branchName),
          createdTime: toStringOrNull(row.createdTime),
          createdBy: toStringOrNull(row.createdBy),
          finishedTime: toStringOrNull(row.finishedTime),
          scheduleRid: toStringOrNull(row.scheduleRid),
        },
      },
    }
  },
  outputs: {
    build: {
      type: 'object',
      description: 'Build',
      properties: {
        rid: { type: 'string', description: 'Build RID', nullable: true },
        status: {
          type: 'string',
          description: 'RUNNING, SUCCEEDED, FAILED, or CANCELED',
          nullable: true,
        },
        branchName: { type: 'string', description: 'Branch the build runs on', nullable: true },
        createdTime: { type: 'string', description: 'When the build was created', nullable: true },
        createdBy: { type: 'string', description: 'User who created it', nullable: true },
        finishedTime: {
          type: 'string',
          description: 'When it finished; null while running',
          nullable: true,
        },
        scheduleRid: {
          type: 'string',
          description: 'Schedule that started it, if any',
          nullable: true,
        },
      },
    },
  },
}
