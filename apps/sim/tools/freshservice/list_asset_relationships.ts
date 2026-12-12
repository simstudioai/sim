import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_RELATIONSHIP_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListAssetRelationshipsParams,
  FreshserviceRelationshipsResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListAssetRelationshipsTool: ToolConfig<
  FreshserviceListAssetRelationshipsParams,
  FreshserviceRelationshipsResponse
> = {
  id: 'freshservice_list_asset_relationships',
  name: 'Freshservice List Asset Relationships',
  description: 'List the relationships of an asset.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    assetId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Asset display ID, such as 12',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/assets/${freshserviceId(params.assetId, 'assetId')}/relationships`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        relationships: toArray(data.relationships).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_RELATIONSHIP_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    relationships: {
      type: 'array',
      description: 'Relationships',
      items: { type: 'object', properties: FRESHSERVICE_RELATIONSHIP_PROPERTIES },
    },
  },
}
