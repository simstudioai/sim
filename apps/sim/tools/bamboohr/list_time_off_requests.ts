import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRListTimeOffRequestsParams,
  BambooHRListTimeOffRequestsResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_PAGINATION_OUTPUT,
  BAMBOOHR_READ_RETRY,
  BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  bambooHRHeaders,
  bambooHRUrl,
  mapBambooHRPageMeta,
  mapBambooHRTimeOffRequest,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListTimeOffRequestsTool: ToolConfig<
  BambooHRListTimeOffRequestsParams,
  BambooHRListTimeOffRequestsResponse
> = {
  id: 'bamboohr_list_time_off_requests',
  name: 'BambooHR List Time Off Requests',
  description:
    'List BambooHR time off requests you may see, filtered by employee, dates, or status. Notes are left out unless you include them.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "OData filter using and, such as status eq 'approved' and startDate ge '2026-04-01'. Filterable: id, employeeId, categoryId, startDate, endDate, amount, unit, status, requestedAt",
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort, such as startDate asc. Defaults to requestedAt desc',
    },
    includeNotes: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Also return the requester's and approver's notes, which can describe health or family matters",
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
      description: 'Requests per page',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, '/api/v1/time-off/requests', {
        filter: params.filter?.trim(),
        orderBy: params.orderBy?.trim(),
        page: params.page,
        pageSize: params.pageSize,
      }),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response, params) => {
    const { data, meta } = toRecord(await response.json())
    return {
      success: true,
      output: {
        requests: toArray(data).map((request) =>
          mapBambooHRTimeOffRequest(request, params?.includeNotes === true)
        ),
        pagination: mapBambooHRPageMeta(meta),
      },
    }
  },

  outputs: {
    requests: {
      type: 'array',
      description: 'Time off requests',
      items: BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
    },
    pagination: BAMBOOHR_PAGINATION_OUTPUT,
  },
}
