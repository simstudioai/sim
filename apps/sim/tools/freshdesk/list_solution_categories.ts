import { FRESHDESK_SOLUTION_CATEGORY_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskAuthParams,
  FreshdeskSolutionCategoriesResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListSolutionCategoriesTool: ToolConfig<
  FreshdeskAuthParams,
  FreshdeskSolutionCategoriesResponse
> = {
  id: 'freshdesk_list_solution_categories',
  name: 'Freshdesk List Solution Categories',
  description: 'List the knowledge base categories.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: { ...FRESHDESK_AUTH_PARAMS },
  request: {
    ...FRESHDESK_READ,
    url: (params) => freshdeskUrl(params.domain, '/solutions/categories'),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      categories: mapFreshdeskList(await response.json(), FRESHDESK_SOLUTION_CATEGORY_PROPERTIES),
    },
  }),
  outputs: {
    categories: {
      type: 'array',
      description: 'Knowledge base categories',
      items: { type: 'object', properties: FRESHDESK_SOLUTION_CATEGORY_PROPERTIES },
    },
  },
}
