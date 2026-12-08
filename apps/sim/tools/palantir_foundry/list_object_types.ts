import { NEXT_PAGE_OUTPUT, OBJECT_TYPE_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListObjectTypesParams,
  FoundryListObjectTypesResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapObjectType,
  ontologyParam,
  ontologyPath,
  pagination,
  paginationParams,
  readPage,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListObjectTypesTool: ToolConfig<
  FoundryListObjectTypesParams,
  FoundryListObjectTypesResponse
> = {
  id: 'palantir_foundry_list_object_types',
  name: 'Palantir Foundry List Object Types',
  description: 'List the object types in a Foundry ontology with their primary keys.',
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
      foundryUrl(params.instanceUrl, `${ontologyPath(params)}/objectTypes`, pagination(params)),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken } = await readPage(response)
    return { success: true, output: { objectTypes: data.map(mapObjectType), nextPageToken } }
  },
  outputs: {
    objectTypes: {
      type: 'array',
      description: 'Object types on this page',
      items: { type: 'object', properties: OBJECT_TYPE_PROPERTIES },
    },
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
