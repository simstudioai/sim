import { toArray, toRecord } from '@sim/utils/object'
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

const MAX_IDS = 100

/** A delete with no IDs must never be sent, and Freshservice takes at most 100 at a time. */
function requiredIds(value: string): string {
  const ids = freshserviceIds(value, 'relationshipIds') ?? []
  if (ids.length === 0) throw new Error('relationshipIds must list at least one ID')
  if (ids.length > MAX_IDS) throw new Error(`relationshipIds can list at most ${MAX_IDS} IDs`)
  return ids.join(',')
}

export const freshserviceDeleteRelationshipsTool: ToolConfig<
  FreshserviceDeleteRelationshipsParams,
  FreshserviceRelationshipIdsResponse
> = {
  id: 'freshservice_delete_relationships',
  name: 'Freshservice Delete Relationships',
  description:
    'Delete up to 100 relationships by ID. When only some can be deleted, failed lists the others.',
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
  transformResponse: async (response, params) => {
    if (response.status !== 207) {
      return {
        success: true,
        output: { relationshipIds: requiredIds(params?.relationshipIds ?? '') },
      }
    }
    // 207 Multi-Status: one entry per ID, {id, http_code: 204} when deleted, an error otherwise.
    const entries = toArray(await response.json()).map(toRecord)
    const isDeleted = (entry: Record<string, unknown>) => entry.http_code === 204
    return {
      success: true,
      output: {
        relationshipIds: entries
          .filter(isDeleted)
          .map((entry) => String(entry.id))
          .join(','),
        failed: entries.filter((entry) => !isDeleted(entry)),
      },
    }
  },
  outputs: {
    relationshipIds: {
      type: 'string',
      description: 'Comma-separated IDs of the deleted relationships',
    },
    failed: {
      type: 'array',
      description:
        'Relationships that could not be deleted, each with id, http_code and the error, when only some were',
      items: { type: 'json' },
      optional: true,
    },
  },
}
