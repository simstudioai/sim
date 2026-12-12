import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRGetTimeOffBalancesParams,
  BambooHRGetTimeOffBalancesResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRId,
  bambooHRIdOrNull,
  bambooHRUrl,
  parseBambooHRNumber,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrGetTimeOffBalancesTool: ToolConfig<
  BambooHRGetTimeOffBalancesParams,
  BambooHRGetTimeOffBalancesResponse
> = {
  id: 'bamboohr_get_time_off_balances',
  name: 'BambooHR Get Time Off Balances',
  description:
    "Get an employee's time off balances as of a date. A zero balance on a discretionary policy does not mean the time cannot be requested.",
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
    asOfDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Balance as of this date (YYYY-MM-DD); a future date projects it. Defaults to today',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/employees/${bambooHRId(params.employeeId, 'Employee ID')}/time_off/calculator`,
        { end: params.asOfDate?.trim() }
      ),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      balances: toArray(await response.json())
        .map(toRecord)
        .map((balance) => ({
          timeOffTypeId: bambooHRIdOrNull(balance.timeOffType),
          name: toStringOrNull(balance.name),
          units: toStringOrNull(balance.units),
          balance: parseBambooHRNumber(balance.balance),
          usedYearToDate: parseBambooHRNumber(balance.usedYearToDate),
          policyType: toStringOrNull(balance.policyType),
          asOf: toStringOrNull(balance.end),
        })),
    },
  }),

  outputs: {
    balances: {
      type: 'array',
      description: 'Balances by time off type you may see',
      items: {
        type: 'object',
        properties: {
          timeOffTypeId: { type: 'string', description: 'Time off type ID', nullable: true },
          name: { type: 'string', description: 'Time off type', nullable: true },
          units: { type: 'string', description: 'hours or days', nullable: true },
          balance: { type: 'number', description: 'Balance', nullable: true },
          usedYearToDate: { type: 'number', description: 'Used this year', nullable: true },
          policyType: {
            type: 'string',
            description: 'accruing, discretionary, or manual',
            nullable: true,
          },
          asOf: { type: 'string', description: 'Date of the balance', nullable: true },
        },
      },
    },
  },
}
