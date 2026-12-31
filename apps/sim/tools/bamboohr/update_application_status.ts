import type {
  BambooHRUpdateApplicationStatusParams,
  BambooHRUpdateApplicationStatusResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  bambooHRId,
  bambooHRJsonHeaders,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrUpdateApplicationStatusTool: ToolConfig<
  BambooHRUpdateApplicationStatusParams,
  BambooHRUpdateApplicationStatusResponse
> = {
  id: 'bamboohr_update_application_status',
  name: 'BambooHR Update Application Status',
  description: 'Move a BambooHR job application to another status.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    applicationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Application ID',
    },
    statusId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Status ID from List Applicant Statuses',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/applicant_tracking/applications/${bambooHRId(params.applicationId, 'Application ID')}/status`
      ),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: (params) => ({ status: Number(bambooHRId(params.statusId, 'Status ID')) }),
  },

  dryRunOutput: (params) => ({
    applicationId: String(params.applicationId ?? '').trim(),
    statusId: String(params.statusId ?? '').trim(),
  }),

  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      applicationId: String(params?.applicationId ?? '').trim(),
      statusId: String(params?.statusId ?? '').trim(),
    },
  }),

  outputs: {
    applicationId: { type: 'string', description: 'Application ID' },
    statusId: { type: 'string', description: 'Its new status ID' },
  },
}
