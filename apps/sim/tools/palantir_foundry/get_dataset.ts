import { toStringOrNull } from '@sim/utils/coerce'
import type {
  FoundryGetDatasetParams,
  FoundryGetDatasetResponse,
} from '@/tools/palantir_foundry/types'
import {
  datasetPath,
  datasetRidParam,
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  readRecord,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetDatasetTool: ToolConfig<
  FoundryGetDatasetParams,
  FoundryGetDatasetResponse
> = {
  id: 'palantir_foundry_get_dataset',
  name: 'Palantir Foundry Get Dataset',
  description: 'Get the name and location of a Foundry dataset.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    datasetRid: datasetRidParam,
  },
  request: {
    ...foundryGet,
    url: (params) => foundryUrl(params.instanceUrl, datasetPath(params)),
  },
  transformResponse: async (response) => {
    const row = await readRecord(response)
    return {
      success: true,
      output: {
        dataset: {
          rid: toStringOrNull(row.rid),
          name: toStringOrNull(row.name),
          parentFolderRid: toStringOrNull(row.parentFolderRid),
        },
      },
    }
  },
  outputs: {
    dataset: {
      type: 'object',
      description: 'Dataset',
      properties: {
        rid: { type: 'string', description: 'Dataset RID', nullable: true },
        name: { type: 'string', description: 'Dataset name', nullable: true },
        parentFolderRid: {
          type: 'string',
          description: 'RID of the folder that holds it',
          nullable: true,
        },
      },
    },
  },
}
