import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ASSET_TYPE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAssetTypesPageResponse,
  FreshserviceListAssetTypesParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListAssetTypesTool: ToolConfig<
  FreshserviceListAssetTypesParams,
  FreshserviceAssetTypesPageResponse
> = {
  id: 'freshservice_list_asset_types',
  name: 'Freshservice List Asset Types',
  description: 'List asset types.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
    },
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 100 (default 30)',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) => freshserviceUrl(params.domain, '/asset_types', freshservicePage(params)),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        assetTypes: toArray(data.asset_types).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_ASSET_TYPE_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    assetTypes: {
      type: 'array',
      description: 'Asset types on this page',
      items: { type: 'object', properties: FRESHSERVICE_ASSET_TYPE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
