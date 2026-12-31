import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_SOLUTION_CATEGORY_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceCategoriesPageResponse,
  FreshserviceListSolutionCategoriesParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListSolutionCategoriesTool: ToolConfig<
  FreshserviceListSolutionCategoriesParams,
  FreshserviceCategoriesPageResponse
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
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/solutions/categories', {
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params),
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
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    categories: {
      type: 'array',
      description: 'Categories',
      items: { type: 'object', properties: FRESHSERVICE_SOLUTION_CATEGORY_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
