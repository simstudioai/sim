import { NEXT_PAGE_OUTPUT, OBJECTS_OUTPUT } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListLinkedObjectsParams,
  FoundryListLinkedObjectsResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  names,
  objectPath,
  objectTypeParam,
  ontologyParam,
  orderByParam,
  orderByQuery,
  pagination,
  paginationParams,
  primaryKeyParam,
  readPage,
  segment,
  selectParam,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListLinkedObjectsTool: ToolConfig<
  FoundryListLinkedObjectsParams,
  FoundryListLinkedObjectsResponse
> = {
  id: 'palantir_foundry_list_linked_objects',
  name: 'Palantir Foundry List Linked Objects',
  description: 'List the objects linked to a Foundry object through one link type.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    primaryKey: primaryKeyParam,
    linkType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Link type API name, from List Link Types',
    },
    select: selectParam,
    orderBy: orderByParam,
    ...paginationParams,
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${objectPath(params)}/links/${segment(params.linkType, 'linkType')}`,
        {
          ...pagination(params),
          select: names(params.select),
          orderBy: orderByQuery(params.orderBy),
        }
      ),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken } = await readPage(response)
    return { success: true, output: { objects: data, nextPageToken } }
  },
  outputs: {
    objects: OBJECTS_OUTPUT,
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
