import { toRecord } from '@sim/utils/object'
import type {
  FreshserviceCreateRelationshipsParams,
  FreshserviceJobIdResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceArray,
  freshserviceUrl,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateRelationshipsTool: ToolConfig<
  FreshserviceCreateRelationshipsParams,
  FreshserviceJobIdResponse
> = {
  id: 'freshservice_create_relationships',
  name: 'Freshservice Create Relationships',
  description:
    'Create relationships in the background. Pass the returned jobId to Get Job to see the result within an hour.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    relationships: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of {relationship_type_id, primary_id, primary_type, secondary_id, secondary_type}; types are asset, requester, agent, department or software',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, '/relationships/bulk-create'),
    method: 'POST',
    body: (params) => {
      const relationships = freshserviceArray(params.relationships, 'relationships') ?? []
      if (relationships.length === 0)
        throw new Error('relationships must list at least one relationship')
      return { relationships }
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { jobId: typeof data.job_id === 'string' ? data.job_id : null },
    }
  },
  outputs: {
    jobId: { type: 'string', description: 'Pass to Get Job to see the result', nullable: true },
  },
}
