import {
  NEXT_PAGE_OUTPUT,
  OBJECTS_OUTPUT,
  TOTAL_COUNT_OUTPUT,
} from '@/tools/palantir_foundry/outputs'
import type {
  FoundryLoadObjectSetParams,
  FoundryLoadObjectSetResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryReadPost,
  foundryUrl,
  names,
  ontologyParam,
  ontologyPath,
  orderByParam,
  pagination,
  paginationParams,
  readPage,
  requiredJsonObject,
  searchOrderBy,
  selectParam,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryLoadObjectSetTool: ToolConfig<
  FoundryLoadObjectSetParams,
  FoundryLoadObjectSetResponse
> = {
  id: 'palantir_foundry_load_object_set',
  name: 'Palantir Foundry Load Object Set',
  description:
    'Load objects from a Foundry object set, which can filter, follow links, and combine sets in one call.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectSet: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Object set definition, e.g. {"type":"searchAround","link":"parts","objectSet":{"type":"filter","where":{"type":"eq","field":"status","value":"OPEN"},"objectSet":{"type":"base","objectType":"WorkOrder"}}}. Types include base, filter, searchAround, union, intersect, subtract',
    },
    select: selectParam,
    orderBy: orderByParam,
    ...paginationParams,
  },
  request: {
    ...foundryReadPost,
    url: (params) =>
      foundryUrl(params.instanceUrl, `${ontologyPath(params)}/objectSets/loadObjects`),
    body: (params) => ({
      objectSet: requiredJsonObject(params.objectSet, 'objectSet'),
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
