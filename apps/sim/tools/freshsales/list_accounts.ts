import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_ACCOUNT_PROPERTIES } from '@/tools/freshsales/outputs'
import type {
  FreshsalesAccountsPageResponse,
  FreshsalesListAccountsParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_PAGE_PARAM,
  FRESHSALES_READ,
  freshsalesId,
  freshsalesNextPage,
  freshsalesPage,
  freshsalesSortType,
  freshsalesTotal,
  freshsalesUrl,
  TOTAL_OUTPUT,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesListAccountsTool: ToolConfig<
  FreshsalesListAccountsParams,
  FreshsalesAccountsPageResponse
> = {
  id: 'freshsales_list_accounts',
  name: 'Freshsales List Accounts',
  description:
    'List the accounts in a view, 25 per page. Use List Views to find the view ID, such as All Accounts.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    viewId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the account view to list; List Views gives the IDs',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Field to sort by: open_deals_amount, created_at, updated_at or last_contacted',
    },
    sortType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order: asc or desc',
    },
    ...FRESHSALES_PAGE_PARAM,
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/sales_accounts/view/${freshsalesId(params.viewId, 'viewId')}`,
        {
          page: freshsalesPage(params.page),
          sort: params.sort?.trim(),
          sort_type: freshsalesSortType(params.sortType),
        }
      ),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        accounts: toArray(data.sales_accounts).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_ACCOUNT_PROPERTIES)
        ),
        total: freshsalesTotal(data.meta),
        nextPage: freshsalesNextPage(data.meta, params?.page),
      },
    }
  },
  outputs: {
    accounts: {
      type: 'array',
      description: 'Accounts on this page',
      items: { type: 'object', properties: FRESHSALES_ACCOUNT_PROPERTIES },
    },
    total: TOTAL_OUTPUT,
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
