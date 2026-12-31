import { toRecord } from '@sim/utils/object'
import type {
  BambooHRCreateEmployeeParams,
  BambooHREmployeeWriteResponse,
} from '@/tools/bamboohr/types'
import {
  assertBambooHRRecordFields,
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  bambooHRIdOrNull,
  bambooHRJsonHeaders,
  bambooHRUrl,
  parseBambooHRObject,
} from '@/tools/bamboohr/utils'
import { dryRunId } from '@/tools/dry-run'
import type { ToolConfig } from '@/tools/types'

export const bamboohrCreateEmployeeTool: ToolConfig<
  BambooHRCreateEmployeeParams,
  BambooHREmployeeWriteResponse
> = {
  id: 'bamboohr_create_employee',
  name: 'BambooHR Create Employee',
  description: 'Create an employee in BambooHR.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    firstName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First name',
    },
    lastName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Last name',
    },
    values: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Other fields to set, as a JSON object by field name, such as {"workEmail": "ana@acme.com", "hireDate": "2026-02-01", "employmentHistoryStatus": "Full-Time"}. List values such as jobTitle must match an existing option',
    },
  },

  request: {
    url: (params) => bambooHRUrl(params, '/api/v1/employees'),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: (params) => {
      const values = parseBambooHRObject(params.values, 'Values')
      assertBambooHRRecordFields(values)
      return { ...values, firstName: params.firstName, lastName: params.lastName }
    },
  },

  dryRunOutput: () => ({ employeeId: dryRunId('employee') }),

  transformResponse: async (response) => {
    const employeeId = bambooHRIdOrNull(toRecord(await response.json()).id)
    if (!employeeId) throw new Error('BambooHR created the employee but returned no ID')
    return { success: true, output: { employeeId } }
  },

  outputs: {
    employeeId: { type: 'string', description: 'Internal ID of the new employee' },
  },
}
