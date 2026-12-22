import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRListEmployeeFilesParams,
  BambooHRListEmployeeFilesResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRId,
  bambooHRIdOrNull,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListEmployeeFilesTool: ToolConfig<
  BambooHRListEmployeeFilesParams,
  BambooHRListEmployeeFilesResponse
> = {
  id: 'bamboohr_list_employee_files',
  name: 'BambooHR List Employee Files',
  description: 'List the file sections and files you may see for an employee.',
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
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/employees/${bambooHRId(params.employeeId, 'Employee ID')}/files/view`
      ),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      categories: toArray(toRecord(await response.json()).categories)
        .map(toRecord)
        .map((category) => ({
          id: bambooHRIdOrNull(category.id),
          name: toStringOrNull(category.name),
          canUploadFiles: category.canUploadFiles === 'yes',
          files: toArray(category.files)
            .map(toRecord)
            .map((file) => ({
              id: bambooHRIdOrNull(file.id),
              name: toStringOrNull(file.name),
              originalFileName: toStringOrNull(file.originalFileName),
              size: toNumberOrNull(file.size),
              dateCreated: toStringOrNull(file.dateCreated),
              sharedWithEmployee: file.shareWithEmployee === 'yes',
            })),
        })),
    },
  }),

  outputs: {
    categories: {
      type: 'array',
      description: 'File sections',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Section ID', nullable: true },
          name: { type: 'string', description: 'Section name', nullable: true },
          canUploadFiles: { type: 'boolean', description: 'Whether you may upload here' },
          files: {
            type: 'array',
            description: 'Files: id, name, originalFileName, size, dateCreated, sharedWithEmployee',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'File ID', nullable: true },
                name: { type: 'string', description: 'File name', nullable: true },
                originalFileName: {
                  type: 'string',
                  description: 'Name it was uploaded with',
                  nullable: true,
                },
                size: { type: 'number', description: 'Size in bytes', nullable: true },
                dateCreated: {
                  type: 'string',
                  description: 'When it was uploaded',
                  nullable: true,
                },
                sharedWithEmployee: {
                  type: 'boolean',
                  description: 'Whether the employee can see it',
                },
              },
            },
          },
        },
      },
    },
  },
}
