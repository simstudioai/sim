import type {
  FreshserviceDeleteRelationshipsParams,
  FreshserviceRelationshipIdsResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceIds,
  freshserviceUrl,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceDeleteRelationshipsTool: ToolConfig<
  FreshserviceDeleteRelationshipsParams,
  FreshserviceRelationshipIdsResponse
> = {
  id: 'freshservice_delete_relationships',
  name: 'Freshservice Delete Relationships',
  description: 'Delete relationships by ID.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    relationshipIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated relationship IDs',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, '/relationships', {
        ids: freshserviceIds(params.relationshipIds, 'relationshipIds')?.join(','),
      }),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { relationshipIds: String(params?.relationshipIds ?? '') },
  }),
  outputs: {
    relationshipIds: { type: 'string', description: 'The ID you passed' },
  },
}
