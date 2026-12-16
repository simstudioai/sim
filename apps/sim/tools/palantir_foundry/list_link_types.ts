import { LINK_TYPE_PROPERTIES, NEXT_PAGE_OUTPUT } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListLinkTypesParams,
  FoundryListLinkTypesResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapLinkType,
  objectTypeParam,
  objectTypePath,
  ontologyParam,
  pagination,
  paginationParams,
  readPage,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListLinkTypesTool: ToolConfig<
  FoundryListLinkTypesParams,
  FoundryListLinkTypesResponse
> = {
  id: 'palantir_foundry_list_link_types',
  name: 'Palantir Foundry List Link Types',
  description: 'List the links that lead from a Foundry object type to related object types.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    ...paginationParams,
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${objectTypePath(params)}/outgoingLinkTypes`,
        pagination(params)
      ),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken } = await readPage(response)
    return { success: true, output: { linkTypes: data.map(mapLinkType), nextPageToken } }
  },
  outputs: {
    linkTypes: {
      type: 'array',
      description: 'Outgoing link types on this page',
      items: { type: 'object', properties: LINK_TYPE_PROPERTIES },
    },
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
