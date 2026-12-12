import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_RELATIONSHIP_TYPE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListRelationshipTypesParams,
  FreshserviceRelationshipTypesPageResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRelationshipTypesTool: ToolConfig<
  FreshserviceListRelationshipTypesParams,
  FreshserviceRelationshipTypesPageResponse
> = {
  id: 'freshservice_list_relationship_types',
  name: 'Freshservice List Relationship Types',
  description: 'List relationship types.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/relationship_types', freshservicePage(params)),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        relationshipTypes: toArray(data.relationship_types).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_RELATIONSHIP_TYPE_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    relationshipTypes: {
      type: 'array',
      description: 'Relationship types',
      items: { type: 'object', properties: FRESHSERVICE_RELATIONSHIP_TYPE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
