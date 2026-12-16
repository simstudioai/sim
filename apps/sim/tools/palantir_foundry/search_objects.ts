import {
  NEXT_PAGE_OUTPUT,
  OBJECTS_OUTPUT,
  TOTAL_COUNT_OUTPUT,
} from '@/tools/palantir_foundry/outputs'
import type {
  FoundrySearchObjectsParams,
  FoundrySearchObjectsResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryReadPost,
  foundryUrl,
  names,
  objectsPath,
  objectTypeParam,
  ontologyParam,
  optionalJsonObject,
  pagination,
  paginationParams,
  readPage,
  searchOrderBy,
  selectParam,
  whereParam,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundrySearchObjectsTool: ToolConfig<
  FoundrySearchObjectsParams,
  FoundrySearchObjectsResponse
> = {
  id: 'palantir_foundry_search_objects',
  name: 'Palantir Foundry Search Objects',
  description: 'Find Foundry objects of one type that match a filter.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    where: whereParam,
    select: selectParam,
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated properties to sort by, e.g. status:asc,createdAt:desc, or relevance for text filters',
    },
    ...paginationParams,
  },
  request: {
    ...foundryReadPost,
    url: (params) => foundryUrl(params.instanceUrl, `${objectsPath(params)}/search`),
    body: (params) => ({
      where: optionalJsonObject(params.where, 'where'),
      orderBy: searchOrderBy(params.orderBy),
      ...pagination(params),
      select: names(params.select),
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
