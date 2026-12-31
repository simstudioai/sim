import type {
  BambooHREmployeeWriteResponse,
  BambooHRUpdateEmployeeParams,
} from '@/tools/bamboohr/types'
import {
  assertBambooHRRecordFields,
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  bambooHRId,
  bambooHRJsonHeaders,
  bambooHRUrl,
  parseBambooHRValues,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrUpdateEmployeeTool: ToolConfig<
  BambooHRUpdateEmployeeParams,
  BambooHREmployeeWriteResponse
> = {
  id: 'bamboohr_update_employee',
  name: 'BambooHR Update Employee',
  description:
    'Update fields of a BambooHR employee. To terminate someone or change their employment status, create a row in the employmentStatus table instead.',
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
    values: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Fields to set, as a JSON object by field name, such as {"workEmail": "ana@acme.com", "department": "Sales"}',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, `/api/v1/employees/${bambooHRId(params.employeeId, 'Employee ID')}`),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: (params) => {
      const values = parseBambooHRValues(params.values, 'Values')
      assertBambooHRRecordFields(values)
      return values
    },
  },

  dryRunOutput: (params) => ({ employeeId: String(params.employeeId ?? '').trim() }),

  transformResponse: async (_response, params) => ({
    success: true,
    output: { employeeId: String(params?.employeeId ?? '').trim() },
  }),

  outputs: {
    employeeId: { type: 'string', description: 'Internal ID of the updated employee' },
  },
}
