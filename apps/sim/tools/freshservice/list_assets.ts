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
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshserviceNextPageByCount,
  freshserviceNumber,
  freshserviceQuery,
  freshserviceQueryPage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

/** Freshservice cannot sort searched or filtered assets. */
function sortable(params: FreshserviceListAssetsParams): boolean {
  return !params.search?.trim() && !params.filter?.trim()
}

export const freshserviceListAssetsTool: ToolConfig<
  FreshserviceListAssetsParams,
  FreshserviceAssetsPageResponse
> = {
  id: 'freshservice_list_assets',
  name: 'Freshservice List Assets',
  description:
    'List assets, newest first, optionally searched or filtered. Searches and filters return 30 per page; filters stop at page 40.',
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
      description: "Filter, such as asset_state:'IN STOCK' AND created_at:>'2026-01-01'",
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
      description: 'id, created_at or updated_at',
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
    url: (params) =>
      freshserviceUrl(params.domain, '/assets', {
        search: params.search?.trim() ? freshserviceQuery(params.search) : undefined,
        filter: params.filter?.trim() ? freshserviceQuery(params.filter) : undefined,
        include: params.includeTypeFields ? 'type_fields' : undefined,
        trashed: params.trashed || undefined,
        order_by: sortable(params) ? params.orderBy : undefined,
        order_type: sortable(params) ? params.orderType : undefined,
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshserviceQueryPage(params, Boolean(params.search?.trim() || params.filter?.trim())),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const entries = toArray(data.assets)
    return {
      success: true,
      output: {
        assets: entries.map((entry) => mapFreshservice(entry, FRESHSERVICE_ASSET_PROPERTIES)),
        nextPage:
          freshserviceNextPage(response) ??
          (params?.search?.trim() || params?.filter?.trim()
            ? freshserviceNextPageByCount(entries.length, params?.page)
            : null),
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
