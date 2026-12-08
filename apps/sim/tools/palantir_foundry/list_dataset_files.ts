import { DATASET_FILE_PROPERTIES, NEXT_PAGE_OUTPUT } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListDatasetFilesParams,
  FoundryListDatasetFilesResponse,
} from '@/tools/palantir_foundry/types'
import {
  branchNameParam,
  datasetPath,
  datasetRidParam,
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapDatasetFile,
  pagination,
  paginationParams,
  readPage,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListDatasetFilesTool: ToolConfig<
  FoundryListDatasetFilesParams,
  FoundryListDatasetFilesResponse
> = {
  id: 'palantir_foundry_list_dataset_files',
  name: 'Palantir Foundry List Dataset Files',
  description: 'List the files in a Foundry dataset.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    datasetRid: datasetRidParam,
    pathPrefix: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only files whose path starts with this',
    },
    branchName: branchNameParam,
    ...paginationParams,
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(params.instanceUrl, `${datasetPath(params)}/files`, {
        ...pagination(params),
        pathPrefix: params.pathPrefix?.trim(),
        branchName: params.branchName?.trim(),
      }),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken } = await readPage(response)
    return { success: true, output: { files: data.map(mapDatasetFile), nextPageToken } }
  },
  outputs: {
    files: {
      type: 'array',
      description: 'Files on this page',
      items: { type: 'object', properties: DATASET_FILE_PROPERTIES },
    },
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
