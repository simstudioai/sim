import type {
  BambooHRGetEmployeeFileParams,
  BambooHRGetEmployeeFileResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRFileName,
  bambooHRId,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrGetEmployeeFileTool: ToolConfig<
  BambooHRGetEmployeeFileParams,
  BambooHRGetEmployeeFileResponse
> = {
  id: 'bamboohr_get_employee_file',
  name: 'BambooHR Get Employee File',
  description: "Download an employee's file from BambooHR.",
  version: '1.0.0',
  effect: 'read',
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    employeeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Internal employee ID (a number), not the editable Employee #',
    },
    fileId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'File ID from List Employee Files',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/employees/${bambooHRId(params.employeeId, 'Employee ID')}/files/${bambooHRId(params.fileId, 'File ID')}`
      ),
    method: 'GET',
    headers: (params) => ({ Authorization: `Bearer ${params.accessToken}` }),
    responseType: 'binary',
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const buffer = Buffer.from(await response.arrayBuffer())
    return {
      success: true,
      output: {
        file: {
          name: bambooHRFileName(response.headers.get('content-disposition')),
          mimeType: response.headers.get('content-type') || 'application/octet-stream',
          data: buffer,
          size: buffer.length,
        },
      },
    }
  },

  outputs: {
    file: { type: 'file', description: 'The downloaded file' },
  },
}
