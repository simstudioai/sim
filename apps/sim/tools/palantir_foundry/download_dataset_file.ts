import type {
  FoundryDownloadDatasetFileParams,
  FoundryDownloadDatasetFileResponse,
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
  readFile,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig, ToolFileData } from '@/tools/types'

export const palantirFoundryDownloadDatasetFileTool: ToolConfig<
  FoundryDownloadDatasetFileParams,
  FoundryDownloadDatasetFileResponse<ToolFileData>
> = {
  id: 'palantir_foundry_download_dataset_file',
  name: 'Palantir Foundry Download Dataset File',
  description: 'Download one file from a Foundry dataset.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    datasetRid: datasetRidParam,
    filePath: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'File path inside the dataset, e.g. reports/2026-01.csv',
    },
    branchName: branchNameParam,
  },
  request: {
    ...foundryDownload,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${datasetPath(params)}/files/${segment(params.filePath, 'filePath')}/content`,
        { branchName: params.branchName?.trim() }
      ),

    responseType: 'binary',
  },
  transformResponse: async (response, params) => {
    return {
      success: true,
      output: {
        file: await readFile(response, params?.filePath.split('/').at(-1)?.trim() || 'file'),
      },
    }
  },
  outputs: {
    file: { type: 'file', description: 'Downloaded file' },
  },
}
