import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRListWhosOutParams, BambooHRListWhosOutResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_PAGINATION_OUTPUT,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRIdOrNull,
  bambooHRUrl,
  mapBambooHRPageMeta,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListWhosOutTool: ToolConfig<
  BambooHRListWhosOutParams,
  BambooHRListWhosOutResponse
> = {
  id: 'bamboohr_list_whos_out',
  name: "BambooHR List Who's Out",
  description: 'List approved time off overlapping a date range, for the employees you may see.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    startDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First day of the range (YYYY-MM-DD)',
    },
    endDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Last day of the range (YYYY-MM-DD), at most 366 days after the first',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'OData filter using eq, in, and and, on employeeId, department, division, or location IDs, such as department in (10, 20)',
    },
    directReportsOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only your direct reports',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Entries per page, from 10 to 100',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, '/api/v1/whos-out', {
        start: params.startDate.trim(),
        end: params.endDate.trim(),
        filter: params.filter?.trim(),
        directReportsOnly: params.directReportsOnly === true ? true : undefined,
        includePersons: true,
        page: params.page,
        pageSize: params.pageSize,
      }),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const { data, persons, meta } = toRecord(await response.json())
    const people = toRecord(persons)
    return {
      success: true,
      output: {
        entries: toArray(data)
          .map(toRecord)
          .map((entry) => {
            const employeeId = bambooHRIdOrNull(entry.employeeId)
            return {
              id: bambooHRIdOrNull(entry.id),
              employeeId,
              displayName: employeeId
                ? toStringOrNull(toRecord(people[employeeId]).displayName)
                : null,
              timeOffTypeId: bambooHRIdOrNull(entry.timeOffTypeId),
              start: toStringOrNull(entry.start),
              end: toStringOrNull(entry.end),
            }
          }),
        pagination: mapBambooHRPageMeta(meta),
      },
    }
  },

  outputs: {
    entries: {
      type: 'array',
      description: 'Time off in the range',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Entry ID', nullable: true },
          employeeId: { type: 'string', description: 'Internal employee ID', nullable: true },
          displayName: { type: 'string', description: "Employee's display name", nullable: true },
          timeOffTypeId: { type: 'string', description: 'Time off type ID', nullable: true },
          start: { type: 'string', description: 'First day', nullable: true },
          end: { type: 'string', description: 'Last day', nullable: true },
        },
      },
    },
    pagination: BAMBOOHR_PAGINATION_OUTPUT,
  },
}
