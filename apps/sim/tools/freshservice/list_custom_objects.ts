import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CUSTOM_OBJECT_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_WORKSPACE_PARAM } from '@/tools/freshservice/params'
import type {
  FreshserviceCustomObjectsResponse,
  FreshserviceListCustomObjectsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceFilteredNextPage,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListCustomObjectsTool: ToolConfig<
  FreshserviceListCustomObjectsParams,
  FreshserviceCustomObjectsResponse
> = {
  id: 'freshservice_list_custom_objects',
  name: 'Freshservice List Custom Objects',
  description: 'List the custom objects of the account, to find their IDs.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    workspaceId: FRESHSERVICE_WORKSPACE_PARAM,
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/objects', {
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const customObjects = toArray(data.custom_objects).map((entry) =>
      mapFreshservice(entry, FRESHSERVICE_CUSTOM_OBJECT_PROPERTIES)
    )
    return {
      success: true,
      output: {
        customObjects,
        nextPage: freshserviceFilteredNextPage(response, {
          count: customObjects.length,
          page: params?.page,
          perPage: params?.perPage,
        }),
      },
    }
  },
  outputs: {
    customObjects: {
      type: 'array',
      description: 'Custom objects on this page',
      items: { type: 'object', properties: FRESHSERVICE_CUSTOM_OBJECT_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
