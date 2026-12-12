import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ASSET_REQUEST_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListAssetRequestsParams,
  FreshserviceRequestsPageResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListAssetRequestsTool: ToolConfig<
  FreshserviceListAssetRequestsParams,
  FreshserviceRequestsPageResponse
> = {
  id: 'freshservice_list_asset_requests',
  name: 'Freshservice List Asset Requests',
  description: 'List the tickets, problems and changes linked to an asset.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    assetId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Asset display ID, such as 12',
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/assets/${freshserviceId(params.assetId, 'assetId')}/requests`,
        freshservicePage(params)
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        requests: toArray(data.requests).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_ASSET_REQUEST_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    requests: {
      type: 'array',
      description: 'Linked requests',
      items: { type: 'object', properties: FRESHSERVICE_ASSET_REQUEST_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
