import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type {
  BambooHRListChangedEmployeesParams,
  BambooHRListChangedEmployeesResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListChangedEmployeesTool: ToolConfig<
  BambooHRListChangedEmployeesParams,
  BambooHRListChangedEmployeesResponse
> = {
  id: 'bamboohr_list_changed_employees',
  name: 'BambooHR List Changed Employees',
  description:
    'List the IDs of BambooHR employees added, changed, or deleted since a time. Pass latest back as since on the next run.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    since: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Only changes after this ISO 8601 timestamp, such as 2026-01-31T00:00:00Z',
    },
    changeType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this kind of change: inserted, updated, or deleted. Defaults to all',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, '/api/v1/employees/changed', {
        since: params.since.trim(),
        type: params.changeType?.trim().toLowerCase(),
      }),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const { latest, employees } = toRecord(await response.json())
    return {
      success: true,
      output: {
        latest: toStringOrNull(latest),
        changes: Object.entries(toRecord(employees)).map(([employeeId, change]) => {
          const { action, lastChanged } = toRecord(change)
          return {
            employeeId,
            action: toStringOrNull(action),
            lastChanged: toStringOrNull(lastChanged),
          }
        }),
      },
    }
  },

  outputs: {
    latest: { type: 'string', description: 'Time of the newest change returned', nullable: true },
    changes: {
      type: 'array',
      description: 'Changed employees',
      items: {
        type: 'object',
        properties: {
          employeeId: { type: 'string', description: 'Internal employee ID' },
          action: { type: 'string', description: 'Inserted, Updated, or Deleted', nullable: true },
          lastChanged: {
            type: 'string',
            description: 'When the employee last changed (ISO 8601)',
            nullable: true,
          },
        },
      },
    },
  },
}
