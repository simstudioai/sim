import { omit, toRecord } from '@sim/utils/object'
import type { BambooHRGetEmployeeParams, BambooHRGetEmployeeResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRId,
  bambooHRIdOrNull,
  bambooHRUrl,
  parseBambooHRNames,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrGetEmployeeTool: ToolConfig<
  BambooHRGetEmployeeParams,
  BambooHRGetEmployeeResponse
> = {
  id: 'bamboohr_get_employee',
  name: 'BambooHR Get Employee',
  description:
    'Get chosen fields of one BambooHR employee. Fields that do not exist or that you may not see are listed in missingFields.',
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
      description:
        "Internal employee ID (a number), not the editable Employee #. Use 0 for the connected user's own record",
    },
    fields: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Fields to return, comma-separated, such as firstName, lastName, workEmail, jobTitle, status. Up to 400. Only name what you need: values appear in run logs',
    },
    includeFuture: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return values that take effect in the future',
    },
  },

  request: {
    url: (params) => {
      const fields = parseBambooHRNames(params.fields)
      if (fields.length === 0) throw new Error('Name at least one employee field')
      return bambooHRUrl(
        params,
        `/api/v1/employees/${bambooHRId(params.employeeId, 'Employee ID')}`,
        { fields: fields.join(','), onlyCurrent: params.includeFuture ? false : undefined }
      )
    },
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response, params) => {
    const employee = toRecord(await response.json())
    return {
      success: true,
      output: {
        employeeId: bambooHRIdOrNull(employee.id),
        employee: omit(employee, ['id']),
        missingFields: parseBambooHRNames(params?.fields).filter(
          (field) => field !== 'id' && !/^\d+$/.test(field) && !Object.hasOwn(employee, field)
        ),
      },
    }
  },

  outputs: {
    employeeId: { type: 'string', description: 'Internal employee ID', nullable: true },
    employee: { type: 'json', description: 'The fields you asked for, by name' },
    missingFields: {
      type: 'array',
      description:
        'Fields BambooHR did not return, because they do not exist or your access hides them. Fields asked for by numeric ID are not checked, since BambooHR may return them under their field names',
      items: { type: 'string' },
    },
  },
}
