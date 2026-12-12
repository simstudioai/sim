import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_SOLUTION_CATEGORY_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceCategoriesResponse,
  FreshserviceListSolutionCategoriesParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceNumber,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListSolutionCategoriesTool: ToolConfig<
  FreshserviceListSolutionCategoriesParams,
  FreshserviceCategoriesResponse
> = {
  id: 'freshservice_list_solution_categories',
  name: 'Freshservice List Solution Categories',
  description: 'List solution categories.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/solutions/categories', {
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        categories: toArray(data.categories).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_SOLUTION_CATEGORY_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    categories: {
      type: 'array',
      description: 'Categories',
      items: { type: 'object', properties: FRESHSERVICE_SOLUTION_CATEGORY_PROPERTIES },
    },
  },
}
