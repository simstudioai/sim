import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRListChangedTableRowsParams,
  BambooHRListChangedTableRowsResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRUrl,
  pickTableRow,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const bamboohrListChangedTableRowsTool: ToolConfig<
  BambooHRListChangedTableRowsParams,
  BambooHRListChangedTableRowsResponse
> = {
  id: 'bamboohr_list_changed_table_rows',
  name: 'BambooHR List Changed Table Rows',
  description:
    'List BambooHR table rows of every employee changed since a time. A change to any field of an employee returns all their rows in the table.',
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
    table: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Table name, such as jobInfo, employmentStatus, or a custom table like custom1. List Tables shows them',
    },
    since: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Only changes after this ISO 8601 timestamp, such as 2026-01-31T00:00:00Z',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/employees/changed/tables/${safeUrlPathSegment(params.table, 'table')}`,
        { since: params.since.trim() }
      ),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response, params) => {
    const { employees } = toRecord(await response.json())
    const pickRow = pickTableRow(params)
    return {
      success: true,
      output: {
        employees: Object.entries(toRecord(employees)).map(([employeeId, change]) => {
          const { lastChanged, rows } = toRecord(change)
          return {
            employeeId,
            lastChanged: toStringOrNull(lastChanged),
            rows: toArray(rows).map(pickRow),
          }
        }),
      },
    }
  },

  outputs: {
    employees: {
      type: 'array',
      description: 'Changed employees and their rows',
      items: {
        type: 'object',
        properties: {
          employeeId: { type: 'string', description: 'Internal employee ID' },
          lastChanged: {
            type: 'string',
            description: 'When the employee last changed (ISO 8601)',
            nullable: true,
          },
          rows: {
            type: 'array',
            description: 'Table rows, whose fields depend on the table',
            items: { type: 'object', open: true },
          },
        },
      },
    },
  },
}
