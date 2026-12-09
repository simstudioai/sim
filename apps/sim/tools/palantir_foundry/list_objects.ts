import {
  NEXT_PAGE_OUTPUT,
  OBJECTS_OUTPUT,
  TOTAL_COUNT_OUTPUT,
} from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListObjectsParams,
  FoundryListObjectsResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  names,
  objectsPath,
  objectTypeParam,
  ontologyParam,
  orderByParam,
  orderByQuery,
  pagination,
  paginationParams,
  readPage,
  selectParam,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListObjectsTool: ToolConfig<
  FoundryListObjectsParams,
  FoundryListObjectsResponse
> = {
  id: 'palantir_foundry_list_objects',
  name: 'Palantir Foundry List Objects',
  description: 'List objects of one type from a Foundry ontology.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    select: selectParam,
    orderBy: orderByParam,
    ...paginationParams,
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(params.instanceUrl, objectsPath(params), {
        ...pagination(params),
        select: names(params.select),
        orderBy: orderByQuery(params.orderBy),
      }),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken, totalCount } = await readPage(response)
    return { success: true, output: { objects: data, nextPageToken, totalCount } }
  },
  outputs: {
    objects: OBJECTS_OUTPUT,
    totalCount: TOTAL_COUNT_OUTPUT,
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
