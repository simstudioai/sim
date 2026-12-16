import { NEXT_PAGE_OUTPUT, OBJECT_EDIT_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListObjectEditsParams,
  FoundryListObjectEditsResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryReadPost,
  foundryUrl,
  mapObjectEdit,
  objectTypeParam,
  objectTypePath,
  ontologyParam,
  optionalJsonObject,
  pagination,
  paginationParams,
  readPage,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListObjectEditsTool: ToolConfig<
  FoundryListObjectEditsParams,
  FoundryListObjectEditsResponse
> = {
  id: 'palantir_foundry_list_object_edits',
  name: 'Palantir Foundry List Object Edits',
  description:
    'List who created, changed, or deleted Foundry objects of one type, with the values before and after.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    objectPrimaryKey: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Limit to one object by its primary key property, e.g. {"workOrderId":"WO-1042"}',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'newest_first (default) or oldest_first',
    },
    ...paginationParams,
  },
  request: {
    ...foundryReadPost,
    url: (params) => foundryUrl(params.instanceUrl, `${objectTypePath(params)}/editsHistory`),
    body: (params) => ({
      objectPrimaryKey: optionalJsonObject(params.objectPrimaryKey, 'objectPrimaryKey'),
      sortOrder: params.sortOrder || undefined,
      ...pagination(params),
    }),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken } = await readPage(response)
    return { success: true, output: { objectEdits: data.map(mapObjectEdit), nextPageToken } }
  },
  outputs: {
    objectEdits: {
      type: 'array',
      description: 'Edits on this page; link changes are not included',
      items: { type: 'object', properties: OBJECT_EDIT_PROPERTIES },
    },
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
