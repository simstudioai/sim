import { FRESHDESK_SOLUTION_FOLDER_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskListSolutionFoldersParams,
  FreshdeskSolutionFoldersResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_PAGE_PARAMS,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskNextPage,
  freshdeskPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListSolutionFoldersTool: ToolConfig<
  FreshdeskListSolutionFoldersParams,
  FreshdeskSolutionFoldersResponse
> = {
  id: 'freshdesk_list_solution_folders',
  name: 'Freshdesk List Solution Folders',
  description: 'List the knowledge base folders in a category.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    categoryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the knowledge base category',
    },
    ...FRESHDESK_PAGE_PARAMS,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/solutions/categories/${freshdeskId(params.categoryId, 'categoryId')}/folders`,
        freshdeskPage(params)
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      folders: mapFreshdeskList(await response.json(), FRESHDESK_SOLUTION_FOLDER_PROPERTIES),
      nextPage: freshdeskNextPage(response),
    },
  }),
  outputs: {
    folders: {
      type: 'array',
      description: 'Knowledge base folders on this page',
      items: { type: 'object', properties: FRESHDESK_SOLUTION_FOLDER_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
