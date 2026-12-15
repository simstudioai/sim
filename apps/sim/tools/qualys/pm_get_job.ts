import { QUALYS_PM_JOB_DETAIL_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type { QualysGetJobParams, QualysGetJobResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmGetJobTool: InternalToolConfig<QualysGetJobParams, QualysGetJobResponse> = {
  id: 'qualys_pm_get_job',
  name: 'Qualys Get Patch Job',
  description:
    'Get one Qualys Patch Management job: the devices and tags it targets, the patches it deploys and its schedule.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    jobId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Patch Management job ID, from List Patch Jobs',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_pm_get_job',
      accessToken: params.accessToken,
      domain: params.domain,
      jobId: params.jobId,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysGetJobResponse>(
    'Failed to get Qualys patch job'
  ),

  outputs: {
    job: {
      type: 'object',
      description: 'The job',
      properties: QUALYS_PM_JOB_DETAIL_OUTPUT_PROPERTIES,
    },
  },
}
