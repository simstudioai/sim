import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRGetTableRowsParams, BambooHRRowsResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRId,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const bamboohrGetTableRowsTool: ToolConfig<
  BambooHRGetTableRowsParams,
  BambooHRRowsResponse
> = {
  id: 'bamboohr_get_table_rows',
  name: 'BambooHR Get Table Rows',
  description:
    "Get one employee's rows in a BambooHR table, such as job history, employment status, or assets. Rows may be dated in the future, and come in no set order.",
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
    table: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Table name, such as jobInfo, employmentStatus, or a custom table like custom1. List Tables shows them',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/employees/${bambooHRId(params.employeeId, 'Employee ID')}/tables/${safeUrlPathSegment(params.table, 'table')}`
      ),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: { rows: toArray(await response.json()).map(toRecord) },
  }),

  outputs: {
    rows: {
      type: 'array',
      description: 'Table rows, whose fields depend on the table. Each has an id',
      items: { type: 'object', open: true },
    },
  },
}
