import { toRecord } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  buildZendeskUrl,
  JOB_STATUS_OUTPUT,
  readZendeskJson,
  ZENDESK_ACCOUNT_PARAMS,
  type ZendeskAccountParams,
  zendeskJsonHeaders,
} from '@/tools/zendesk/types'

interface ZendeskGetJobStatusParams extends ZendeskAccountParams {
  jobStatusId: string
}

interface ZendeskGetJobStatusResponse {
  success: boolean
  output: { job_status: Record<string, unknown>; job_id: string | null; success: boolean }
}

/** @see https://developer.zendesk.com/api-reference/ticketing/ticket-management/job_statuses/#show-job-status */
export const zendeskGetJobStatusTool: ToolConfig<
  ZendeskGetJobStatusParams,
  ZendeskGetJobStatusResponse
> = {
  id: 'zendesk_get_job_status',
  name: 'Get Job Status from Zendesk',
  description:
    'Check the progress and results of a bulk or merge job. Zendesk keeps job data for one day',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    jobStatusId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Job ID returned by a bulk or merge operation',
    },
  },

  request: {
    url: (params) =>
      buildZendeskUrl(
        params.subdomain,
        `/job_statuses/${safeUrlPathSegment(params.jobStatusId, 'jobStatusId')}`
      ),
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response)
    const job = toRecord(data.job_status)
    return {
      success: true,
      output: {
        job_status: job,
        job_id: typeof job.id === 'string' ? job.id : null,
        success: true,
      },
    }
  },

  outputs: {
    job_status: JOB_STATUS_OUTPUT,
    job_id: { type: 'string', description: 'The job ID', optional: true },
  },
}
