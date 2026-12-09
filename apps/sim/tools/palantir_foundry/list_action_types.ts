import { ACTION_TYPE_PROPERTIES, NEXT_PAGE_OUTPUT } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListActionTypesParams,
  FoundryListActionTypesResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapActionType,
  ontologyParam,
  ontologyPath,
  pagination,
  paginationParams,
  readPage,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListActionTypesTool: ToolConfig<
  FoundryListActionTypesParams,
  FoundryListActionTypesResponse
> = {
  id: 'palantir_foundry_list_action_types',
  name: 'Palantir Foundry List Action Types',
  description: 'List the actions a Foundry ontology offers, with the parameters each one takes.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    ...paginationParams,
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(params.instanceUrl, `${ontologyPath(params)}/actionTypes`, pagination(params)),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken } = await readPage(response)
    return { success: true, output: { actionTypes: data.map(mapActionType), nextPageToken } }
  },
  outputs: {
    actionTypes: {
      type: 'array',
      description: 'Action types on this page',
      items: { type: 'object', properties: ACTION_TYPE_PROPERTIES },
    },
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
