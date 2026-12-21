import type {
  BambooHRGetEmployeeFileParams,
  BambooHRGetEmployeeFileResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRAuthorization,
  bambooHRId,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import { contentDispositionFileName } from '@/tools/shared/headers'
import type { ToolConfig } from '@/tools/types'

/** The original name in a `Content-Disposition` header, without any path, or a generic one. */
function fileNameFrom(contentDisposition: string | null): string {
  const name = contentDispositionFileName(contentDisposition) ?? ''
  return name.split(/[\\/]/).pop()?.trim() || 'file'
}

export const bamboohrGetEmployeeFileTool: ToolConfig<
  BambooHRGetEmployeeFileParams,
  BambooHRGetEmployeeFileResponse
> = {
  id: 'bamboohr_get_employee_file',
  name: 'BambooHR Get Employee File',
  description: "Download an employee's file from BambooHR.",
  version: '1.0.0',
  effect: 'read',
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
    headers: (params) => ({ Authorization: bambooHRAuthorization(params) }),
    responseType: 'binary',
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const buffer = Buffer.from(await response.arrayBuffer())
    return {
      success: true,
      output: {
        file: {
          name: fileNameFrom(response.headers.get('content-disposition')),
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
