import { toStringOrNull } from '@sim/utils/coerce'
import { omit, toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRGetDirectoryParams,
  BambooHRGetDirectoryResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrGetDirectoryTool: ToolConfig<
  BambooHRGetDirectoryParams,
  BambooHRGetDirectoryResponse
> = {
  id: 'bamboohr_get_directory',
  name: 'BambooHR Get Directory',
  description:
    'Get the published BambooHR company directory: names, job titles, departments, work contact details, and usually managers. It leaves out inactive and hidden employees, so use List Employees for a full roster.',
  version: '1.0.0',
  effect: 'read',
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    includeFuture: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return employees whose hire date is in the future',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, '/api/v1/employees/directory', {
        onlyCurrent: params.includeFuture ? false : undefined,
      }),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const { fields, employees } = toRecord(await response.json())
    return {
      success: true,
      output: {
        fields: toArray(fields)
          .map(toRecord)
          .filter(({ id }) => id !== 'photoUrl')
          .map(({ id, name, type }) => ({
            id: toStringOrNull(id),
            name: toStringOrNull(name),
            type: toStringOrNull(type),
          })),
        employees: toArray(employees).map((employee) => omit(toRecord(employee), ['photoUrl'])),
      },
    }
  },

  outputs: {
    fields: {
      type: 'array',
      description: 'Fields this company publishes',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Field key on each employee', nullable: true },
          name: { type: 'string', description: 'Field label', nullable: true },
          type: { type: 'string', description: 'Field type', nullable: true },
        },
      },
    },
    employees: {
      type: 'array',
      description: 'Employees, keyed by the field ids above',
      items: { type: 'object', open: true },
    },
  },
}
