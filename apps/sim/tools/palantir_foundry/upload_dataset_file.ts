import { createInternalToolOperationInput } from '@/tools/operation-input'
import { DATASET_FILE_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryUploadDatasetFileParams,
  FoundryUploadDatasetFileResponse,
} from '@/tools/palantir_foundry/types'
import {
  branchNameParam,
  datasetRidParam,
  foundryAuthParams,
  foundryOAuth,
} from '@/tools/palantir_foundry/utils'
import type { InternalToolConfig } from '@/tools/types'

export const palantirFoundryUploadDatasetFileTool: InternalToolConfig<
  FoundryUploadDatasetFileParams,
  FoundryUploadDatasetFileResponse
> = {
  id: 'palantir_foundry_upload_dataset_file',
  name: 'Palantir Foundry Upload Dataset File',
  description:
    'Upload a file to a Foundry dataset in a new transaction, replacing any file at the same path.',
  version: '1.0.0',
  effect: 'write',
  oauth: foundryOAuth,
  params: {
    ...foundryAuthParams,
    datasetRid: datasetRidParam,
    filePath: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'File path inside the dataset, e.g. reports/2026-01.csv',
    },
    file: {
      type: 'file',
      required: true,
      visibility: 'user-or-llm',
      description: 'File to upload',
    },
    branchName: branchNameParam,
    transactionType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'UPDATE (default) adds or replaces this file, APPEND only adds new files, SNAPSHOT replaces everything in the dataset. Anything but UPDATE needs branchName',
    },
  },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    datasetFile: {
      type: 'object',
      description: 'Uploaded dataset file',
      properties: DATASET_FILE_PROPERTIES,
    },
  },
}
