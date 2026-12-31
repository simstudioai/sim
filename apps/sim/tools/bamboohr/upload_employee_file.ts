import type {
  BambooHRUploadEmployeeFileParams,
  BambooHRUploadEmployeeFileResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
} from '@/tools/bamboohr/utils'
import type { InternalToolConfig } from '@/tools/types'

export const bamboohrUploadEmployeeFileTool: InternalToolConfig<
  BambooHRUploadEmployeeFileParams,
  BambooHRUploadEmployeeFileResponse
> = {
  id: 'bamboohr_upload_employee_file',
  name: 'BambooHR Upload Employee File',
  description: "Upload a file, under 20 MB, to a section of an employee's files in BambooHR.",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    employeeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Internal employee ID (a number), not the editable Employee #',
    },
    fileCategoryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the file section to upload into, from List Employee Files',
    },
    file: {
      type: 'file',
      required: true,
      visibility: 'user-or-llm',
      description: 'The file to upload',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name to show in BambooHR. Defaults to the file name',
    },
    share: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Let the employee see the file. Defaults to false',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      credentialType: params.credentialType,
      employeeId: params.employeeId,
      fileCategoryId: params.fileCategoryId,
      file: params.file,
      fileName: params.fileName,
      share: params.share,
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    if (!data.success) throw new Error(data.error || 'Failed to upload the file')
    return { success: true, output: data.output }
  },

  outputs: {
    fileId: {
      type: 'string',
      description: 'ID of the new file; null if BambooHR did not say',
      nullable: true,
    },
  },
}
