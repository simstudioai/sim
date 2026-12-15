import type {
  BambooHRCreateTableRowParams,
  BambooHRTableWriteResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  bambooHRId,
  bambooHRJsonHeaders,
  bambooHRUrl,
  parseBambooHRValues,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const bamboohrCreateTableRowTool: ToolConfig<
  BambooHRCreateTableRowParams,
  BambooHRTableWriteResponse
> = {
  id: 'bamboohr_create_table_row',
  name: 'BambooHR Create Table Row',
  description:
    "Add a row to an employee's BambooHR table. Use jobInfo to change someone's role and employmentStatus to change their status or terminate them.",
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
    table: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Table name, such as jobInfo, employmentStatus, or a custom table like custom1. List Tables shows them',
    },
    values: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Column values as a JSON object, such as {"date": "2026-02-01", "jobTitle": "Engineer"}. List values must match an existing option',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1_1/employees/${bambooHRId(params.employeeId, 'Employee ID')}/tables/${safeUrlPathSegment(params.table, 'table')}`
      ),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: (params) => parseBambooHRValues(params.values, 'Values'),
  },

  dryRunOutput: (params) => ({
    employeeId: String(params.employeeId ?? '').trim(),
    table: String(params.table ?? '').trim(),
  }),

  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      employeeId: String(params?.employeeId ?? '').trim(),
      table: params?.table?.trim() ?? '',
    },
  }),

  outputs: {
    employeeId: { type: 'string', description: 'Internal employee ID' },
    table: { type: 'string', description: 'Table name' },
  },
}
