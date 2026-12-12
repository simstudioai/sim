import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ASSET_REQUEST_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListAssetRequestsParams,
  FreshserviceRequestsResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListAssetRequestsTool: ToolConfig<
  FreshserviceListAssetRequestsParams,
  FreshserviceRequestsResponse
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
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/assets/${freshserviceId(params.assetId, 'assetId')}/requests`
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
      },
    }
  },
  outputs: {
    requests: {
      type: 'array',
      description: 'Linked requests',
      items: { type: 'object', properties: FRESHSERVICE_ASSET_REQUEST_PROPERTIES },
    },
  },
}
