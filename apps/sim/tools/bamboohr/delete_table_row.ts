import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type {
  BambooHRDeleteTableRowParams,
  BambooHRDeleteTableRowResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  bambooHRHeaders,
  bambooHRId,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function deletedRow(params: BambooHRDeleteTableRowParams | undefined) {
  return {
    employeeId: String(params?.employeeId ?? '').trim(),
    table: String(params?.table ?? '').trim(),
    rowId: String(params?.rowId ?? '').trim(),
    deleted: true,
  }
}

export const bamboohrDeleteTableRowTool: ToolConfig<
  BambooHRDeleteTableRowParams,
  BambooHRDeleteTableRowResponse
> = {
  id: 'bamboohr_delete_table_row',
  name: 'BambooHR Delete Table Row',
  description:
    "Delete a row from an employee's BambooHR table, such as a job or status history entry. BambooHR refuses rows with pending approvals or tied to an active pay schedule.",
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
    rowId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Row ID from Get Table Rows',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/employees/${bambooHRId(params.employeeId, 'Employee ID')}/tables/${safeUrlPathSegment(params.table, 'table')}/${bambooHRId(params.rowId, 'Row ID')}`
      ),
    method: 'DELETE',
    headers: bambooHRHeaders,
  },

  dryRunOutput: (params) => deletedRow(params),

  transformResponse: async (response, params) => {
    const body = toRecord(await response.json())
    if (body.success !== true) {
      const reason = toStringOrNull(body.error)
      throw new Error(`BambooHR did not delete the row${reason ? `: ${reason}` : ''}`)
    }
    return { success: true, output: deletedRow(params) }
  },

  outputs: {
    employeeId: { type: 'string', description: 'Internal employee ID' },
    table: { type: 'string', description: 'Table name' },
    rowId: { type: 'string', description: 'Deleted row ID' },
    deleted: { type: 'boolean', description: 'True once BambooHR deleted the row' },
  },
}
