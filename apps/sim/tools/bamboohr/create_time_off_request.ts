import type {
  BambooHRCreateTimeOffRequestParams,
  BambooHRTimeOffRequestResponse,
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
import { dryRunId } from '@/tools/dry-run'
import type { ToolConfig } from '@/tools/types'

/** Builds a new time off request, which takes exactly one of `amount` and `dailyAmounts`. */
function buildRequestBody(params: BambooHRCreateTimeOffRequestParams): Record<string, unknown> {
  const dailyAmounts = parseBambooHRDailyAmounts(params.dailyAmounts)
  const hasDaily = dailyAmounts !== undefined && dailyAmounts.length > 0
  const hasAmount = params.amount !== undefined && params.amount !== null
  if (hasDaily === hasAmount) throw new Error('Give exactly one of Amount and Daily Amounts')
  if (hasAmount && !(Number(params.amount) > 0)) throw new Error('Amount must be greater than 0')
  return {
    employeeId: Number(bambooHRId(params.employeeId, 'Employee ID')),
    categoryId: Number(bambooHRId(params.categoryId, 'Category ID')),
    startDate: params.startDate.trim(),
    endDate: params.endDate.trim(),
    ...(hasAmount ? { amount: params.amount } : { dailyAmounts }),
    ...(params.employeeNote?.trim() ? { employeeNote: params.employeeNote.trim() } : {}),
  }
}

export const bamboohrCreateTimeOffRequestTool: ToolConfig<
  BambooHRCreateTimeOffRequestParams,
  BambooHRTimeOffRequestResponse
> = {
  id: 'bamboohr_create_time_off_request',
  name: 'BambooHR Create Time Off Request',
  description:
    "Request time off for an employee in BambooHR. It starts as REQUESTED and goes through the company's approval steps.",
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
    categoryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Time off category ID. List Time Off Types shows the company types; BambooHR does not document that their IDs are category IDs',
    },
    startDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First day off (YYYY-MM-DD)',
    },
    endDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Last day off, inclusive (YYYY-MM-DD)',
    },
    amount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Total amount for the range, in the category unit, spread over working days. Give this or Daily Amounts',
    },
    dailyAmounts: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Amount per day, as [{"date": "2026-04-01", "amount": 8}]. Give this or Amount',
    },
    employeeNote: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Requester's note, up to 1024 characters",
    },
  },

  request: {
    url: (params) => bambooHRUrl(params, '/api/v1/time-off/requests'),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: buildRequestBody,
  },

  dryRunOutput: (params) => {
    const body = buildRequestBody(params)
    return {
      request: {
        id: dryRunId('time_off_request'),
        employeeId: String(body.employeeId),
        categoryId: String(body.categoryId),
        startDate: body.startDate,
        endDate: body.endDate,
        ...(typeof body.amount === 'number' ? { amount: body.amount } : {}),
        status: 'REQUESTED',
      },
    }
  },

  transformResponse: async (response) => ({
    success: true,
    output: { request: mapBambooHRTimeOffRequest(await response.json()) },
  }),

  outputs: {
    request: BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  },
}
