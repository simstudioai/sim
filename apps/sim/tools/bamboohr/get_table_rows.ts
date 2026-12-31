import { toArray } from '@sim/utils/object'
import type { BambooHRGetTableRowsParams, BambooHRRowsResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRId,
  bambooHRUrl,
  pickTableRow,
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
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Columns to return, comma-separated, such as date, jobTitle. Defaults to the main columns of jobInfo and employmentStatus, and to date for other tables, whose columns can hold pay or identity data. Unknown columns are skipped; List Tables shows them',
    },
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

  transformResponse: async (response, params) => ({
    success: true,
    output: { rows: toArray(await response.json()).map(pickTableRow(params)) },
  }),

  outputs: {
    rows: {
      type: 'array',
      description: 'Table rows, whose fields depend on the table. Each has an id',
      items: { type: 'object', open: true },
    },
  },
}
