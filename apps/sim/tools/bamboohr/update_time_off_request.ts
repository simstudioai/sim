import type {
  BambooHRTimeOffRequestResponse,
  BambooHRUpdateTimeOffRequestParams,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  bambooHRId,
  bambooHRJsonHeaders,
  bambooHRUrl,
  mapBambooHRTimeOffRequest,
  parseBambooHRDailyAmounts,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Builds the merge patch: only the fields given change, and a null `employeeNote` clears the note.
 * BambooHR refuses new dates without `dailyAmounts`, because it does not spread the amount over a
 * changed range itself.
 */
function buildPatch(params: BambooHRUpdateTimeOffRequestParams): Record<string, unknown> {
  const categoryId = String(params.categoryId ?? '').trim()
  const startDate = params.startDate?.trim()
  const endDate = params.endDate?.trim()
  const dailyAmounts = parseBambooHRDailyAmounts(params.dailyAmounts)
  const employeeNote = params.employeeNote?.trim()
  if ((startDate || endDate) && !dailyAmounts?.length) {
    throw new Error('Give Daily Amounts when changing the start or end date')
  }
  const clearEmployeeNote = params.clearEmployeeNote === true
  if (clearEmployeeNote && employeeNote) {
    throw new Error('Give a new note or clear the note, not both')
  }
  const patch = {
    ...(categoryId ? { categoryId: Number(bambooHRId(categoryId, 'Category ID')) } : {}),
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : {}),
    ...(dailyAmounts?.length ? { dailyAmounts } : {}),
    ...(employeeNote ? { employeeNote } : {}),
    ...(clearEmployeeNote ? { employeeNote: null } : {}),
  }
  if (Object.keys(patch).length === 0) throw new Error('Give at least one field to change')
  return patch
}

export const bamboohrUpdateTimeOffRequestTool: ToolConfig<
  BambooHRUpdateTimeOffRequestParams,
  BambooHRTimeOffRequestResponse
> = {
  id: 'bamboohr_update_time_off_request',
  name: 'BambooHR Update Time Off Request',
  description:
    'Change a BambooHR time off request. Editing a REQUESTED request replaces it and restarts its approvals, so use the returned ID from then on.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    timeOffRequestId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Time off request ID',
    },
    categoryId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New time off category ID',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New first day off (YYYY-MM-DD). Needs Daily Amounts',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New last day off, inclusive (YYYY-MM-DD). Needs Daily Amounts',
    },
    dailyAmounts: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Amount per day, as [{"date": "2026-04-01", "amount": 8}]. Replaces the whole breakdown and its total',
    },
    employeeNote: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "New requester's note, up to 1024 characters",
    },
    clearEmployeeNote: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Set true to remove the requester's note. Leave the new note blank",
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/time-off/requests/${bambooHRId(params.timeOffRequestId, 'Time off request ID')}`
      ),
    method: 'PATCH',
    headers: bambooHRJsonHeaders,
    body: buildPatch,
  },

  dryRunOutput: (params) => {
    buildPatch(params)
    return { request: { id: String(params.timeOffRequestId ?? '').trim() } }
  },

  transformResponse: async (response) => ({
    success: true,
    output: { request: mapBambooHRTimeOffRequest(await response.json()) },
  }),

  outputs: {
    request: BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  },
}
