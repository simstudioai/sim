import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_SOLUTION_FOLDER_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceFoldersPageResponse,
  FreshserviceListSolutionFoldersParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListSolutionFoldersTool: ToolConfig<
  FreshserviceListSolutionFoldersParams,
  FreshserviceFoldersPageResponse
> = {
  id: 'freshservice_list_solution_folders',
  name: 'Freshservice List Solution Folders',
  description: 'List solution folders.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    categoryId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only folders in this category',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
    },
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 100 (default 30)',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/solutions/folders', {
        category_id: params.categoryId
          ? freshserviceId(params.categoryId, 'categoryId')
          : undefined,
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        folders: toArray(data.folders).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_SOLUTION_FOLDER_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    folders: {
      type: 'array',
      description: 'Folders on this page',
      items: { type: 'object', properties: FRESHSERVICE_SOLUTION_FOLDER_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
