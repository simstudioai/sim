import type {
  BambooHRCreateTimeOffRequestParams,
  BambooHRTimeOffRequestResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_OAUTH,
  BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  bambooHRJsonHeaders,
  bambooHRUrl,
  buildBambooHRTimeOffRequestBody,
  mapBambooHRTimeOffRequest,
} from '@/tools/bamboohr/utils'
import { dryRunId } from '@/tools/dry-run'
import type { ToolConfig } from '@/tools/types'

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
    body: (params) => buildBambooHRTimeOffRequestBody(params),
  },

  dryRunOutput: (params) => {
    const body = buildBambooHRTimeOffRequestBody(params)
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
