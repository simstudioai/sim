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

/** A delete with no IDs must never be sent. */
function requiredIds(value: string): string {
  const ids = freshserviceIds(value, 'relationshipIds') ?? []
  if (ids.length === 0) throw new Error('relationshipIds must list at least one ID')
  return ids.join(',')
}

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
        ids: requiredIds(params.relationshipIds),
      }),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { relationshipIds: requiredIds(params?.relationshipIds ?? '') },
  }),
  outputs: {
    relationshipIds: {
      type: 'string',
      description: 'Comma-separated IDs of the deleted relationships',
    },
  },
}
