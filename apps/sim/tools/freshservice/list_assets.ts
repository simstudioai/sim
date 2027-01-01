import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ASSET_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAssetsPageResponse,
  FreshserviceListAssetsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceFilter,
  freshserviceFilteredNextPage,
  freshserviceNextPage,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListAssetsTool: ToolConfig<
  FreshserviceListAssetsParams,
  FreshserviceAssetsPageResponse
> = {
  id: 'freshservice_list_assets',
  name: 'Freshservice List Assets',
  description:
    'List assets, newest first, optionally searched or filtered. Searches and filters return 30 per page; filters stop at page 40. For accounts created before 31 March 2026; newer accounts use the IT Asset Management API.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    search: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Search, such as name:'dell' or serial_number:'HSN'. Fields: name, asset_tag, serial_number, mac_addresses, ip_addresses, uuid, item_id, imei_number",
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Filter, such as asset_state:'In Stock' AND created_at:>'2026-01-01'",
    },
    includeTypeFields: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include the fields of each asset type; costs extra API calls',
    },
    trashed: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'List assets in the trash',
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'id, created_at, updated_at or name',
    },
    orderType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'asc or desc (default)',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted, or 0 for every workspace',
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) => {
      const search = freshserviceFilter(params.search)
      const filter = freshserviceFilter(params.filter)
      // Searched and filtered assets come in a fixed order and page size.
      const listing: Partial<FreshserviceListAssetsParams> =
        search || filter ? { page: params.page } : params
      return freshserviceUrl(params.domain, '/assets', {
        search,
        filter,
        include: params.includeTypeFields ? 'type_fields' : undefined,
        trashed: params.trashed || undefined,
        order_by: listing.orderBy,
        order_type: listing.orderType,
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(listing),
      })
    },
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const entries = toArray(data.assets)
    return {
      success: true,
      output: {
        assets: entries.map((entry) => mapFreshservice(entry, FRESHSERVICE_ASSET_PROPERTIES)),
        nextPage:
          params?.search?.trim() || params?.filter?.trim()
            ? freshserviceFilteredNextPage(response, {
                count: entries.length,
                page: params.page,
                lastPage: params.filter?.trim() ? 40 : undefined,
              })
            : freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    assets: {
      type: 'array',
      description: 'Assets on this page',
      items: { type: 'object', properties: FRESHSERVICE_ASSET_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
