import { NEXT_PAGE_OUTPUT, QUERY_TYPE_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListQueryTypesParams,
  FoundryListQueryTypesResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapQueryType,
  ontologyParam,
  ontologyPath,
  pagination,
  paginationParams,
  readPage,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListQueryTypesTool: ToolConfig<
  FoundryListQueryTypesParams,
  FoundryListQueryTypesResponse
> = {
  id: 'palantir_foundry_list_query_types',
  name: 'Palantir Foundry List Queries',
  description: 'List the published query functions in a Foundry ontology with their parameters.',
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
      foundryUrl(params.instanceUrl, `${ontologyPath(params)}/queryTypes`, pagination(params)),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken } = await readPage(response)
    return { success: true, output: { queryTypes: data.map(mapQueryType), nextPageToken } }
  },
  outputs: {
    queryTypes: {
      type: 'array',
      description: 'Queries on this page',
      items: { type: 'object', properties: QUERY_TYPE_PROPERTIES },
    },
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
