import type {
  FoundryReadDatasetParams,
  FoundryReadDatasetResponse,
} from '@/tools/palantir_foundry/types'
import {
  branchNameParam,
  datasetPath,
  datasetRidParam,
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryDownload,
  foundryOAuth,
  foundryUrl,
  names,
  rowLimit,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryReadDatasetTool: ToolConfig<
  FoundryReadDatasetParams,
  FoundryReadDatasetResponse
> = {
  id: 'palantir_foundry_read_dataset',
  name: 'Palantir Foundry Read Dataset',
  description:
    'Read rows from a Foundry dataset as CSV. Views are not supported, and row order is not guaranteed.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    datasetRid: datasetRidParam,
    columns: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated column names; omit for all columns',
    },
    rowLimit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Most rows to return, 1 to 10000 (default 100)',
    },
    branchName: branchNameParam,
  },
  request: {
    ...foundryDownload,
    url: (params) =>
      foundryUrl(params.instanceUrl, `${datasetPath(params)}/readTable`, {
        format: 'CSV',
        columns: names(params.columns),
        rowLimit: rowLimit(params.rowLimit),
        branchName: params.branchName?.trim(),
      }),
  },
  transformResponse: async (response) => {
    return { success: true, output: { csv: await response.text() } }
  },
  outputs: {
    csv: { type: 'string', description: 'Rows as CSV text' },
  },
}
