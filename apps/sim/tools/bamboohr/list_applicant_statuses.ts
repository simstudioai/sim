import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRAuthParams,
  BambooHRListApplicantStatusesResponse,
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

export const bamboohrListApplicantStatusesTool: ToolConfig<
  BambooHRAuthParams,
  BambooHRListApplicantStatusesResponse
> = {
  id: 'bamboohr_list_applicant_statuses',
  name: 'BambooHR List Applicant Statuses',
  description: 'List the application statuses configured in BambooHR.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
  },

  request: {
    url: (params) => bambooHRUrl(params, '/api/v1/applicant_tracking/statuses'),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      statuses: toArray(await response.json())
        .map(toRecord)
        .map((status) => ({
          id: bambooHRIdOrNull(status.id),
          code: toStringOrNull(status.code),
          name: toStringOrNull(status.name),
          enabled: status.enabled === true,
        })),
    },
  }),

  outputs: {
    statuses: {
      type: 'array',
      description: 'Application statuses',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Status ID', nullable: true },
          code: { type: 'string', description: 'Status code', nullable: true },
          name: { type: 'string', description: 'Status name', nullable: true },
          enabled: { type: 'boolean', description: 'Whether it is in use' },
        },
      },
    },
  },
}
