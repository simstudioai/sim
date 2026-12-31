import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRListTimeOffTypesParams,
  BambooHRListTimeOffTypesResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRIdOrNull,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListTimeOffTypesTool: ToolConfig<
  BambooHRListTimeOffTypesParams,
  BambooHRListTimeOffTypesResponse
> = {
  id: 'bamboohr_list_time_off_types',
  name: 'BambooHR List Time Off Types',
  description: 'List the time off types you may see, such as vacation or sick leave.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    requestableOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only types the connected user can request',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, '/api/v1/meta/time_off/types', {
        mode: params.requestableOnly === true ? 'request' : undefined,
      }),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      types: toArray(toRecord(await response.json()).timeOffTypes)
        .map(toRecord)
        .map((type) => ({
          id: bambooHRIdOrNull(type.id),
          name: toStringOrNull(type.name),
          units: toStringOrNull(type.units),
          source: toStringOrNull(type.source),
        })),
    },
  }),

  outputs: {
    types: {
      type: 'array',
      description: 'Time off types',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Type ID', nullable: true },
          name: { type: 'string', description: 'Type name', nullable: true },
          units: { type: 'string', description: 'hours or days', nullable: true },
          source: { type: 'string', description: 'internal, remote, or external', nullable: true },
        },
      },
    },
  },
}
