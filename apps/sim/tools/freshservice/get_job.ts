import { isValidUuid } from '@sim/utils/id'
import { toArray, toRecord } from '@sim/utils/object'
import type { FreshserviceGetJobParams, FreshserviceJobResponse } from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceUrl,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

function jobPath(jobId: string): string {
  const id = jobId.trim()
  if (!isValidUuid(id)) throw new Error('jobId must be the job ID from Create Relationships')
  return `/jobs/${id}`
}

export const freshserviceGetJobTool: ToolConfig<FreshserviceGetJobParams, FreshserviceJobResponse> =
  {
    id: 'freshservice_get_job',
    name: 'Freshservice Get Job',
    description: 'Read the result of a background job, such as Create Relationships.',
    version: '1.0.0',
    effect: 'read',
    oauth: FRESHSERVICE_OAUTH,
    errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
    params: {
      ...FRESHSERVICE_AUTH_PARAMS,
      jobId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Job ID from Create Relationships',
      },
    },
    request: {
      ...FRESHSERVICE_READ,
      url: (params) => freshserviceUrl(params.domain, jobPath(params.jobId)),
    },
    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      return {
        success: true,
        output: {
          status: typeof data.status === 'string' ? data.status : null,
          relationships: toArray(data.relationships).map(toRecord),
        },
      }
    },
    outputs: {
      status: {
        type: 'string',
        description: 'queued, in progress, partial, success or failed',
        nullable: true,
      },
      relationships: {
        type: 'array',
        description: 'One result per relationship: success, and the relationship or its errors',
        items: {
          type: 'object',
          properties: {
            success: { type: 'boolean', description: 'Whether it was created' },
            relationship: {
              type: 'json',
              description: 'The relationship, when created',
              optional: true,
            },
            errors: { type: 'json', description: 'Why it was not created', optional: true },
          },
        },
      },
    },
  }
