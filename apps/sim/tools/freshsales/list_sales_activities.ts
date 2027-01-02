import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_SALES_ACTIVITY_PROPERTIES } from '@/tools/freshsales/outputs'
import type {
  FreshsalesListSalesActivitiesParams,
  FreshsalesSalesActivitiesPageResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_PAGE_PARAM,
  FRESHSALES_READ,
  freshsalesNextPage,
  freshsalesNumber,
  freshsalesPage,
  freshsalesTotal,
  freshsalesUrl,
  TOTAL_OUTPUT,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesListSalesActivitiesTool: ToolConfig<
  FreshsalesListSalesActivitiesParams,
  FreshsalesSalesActivitiesPageResponse
> = {
  id: 'freshsales_list_sales_activities',
  name: 'Freshsales List Sales Activities',
  description: 'List sales activities, such as meetings, demos and calls that were logged.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...FRESHSALES_PAGE_PARAM,
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page (default 25)',
    },
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) => {
      const perPage = freshsalesNumber(params.perPage, 'perPage')
      if (perPage !== undefined && (!Number.isSafeInteger(perPage) || perPage < 1)) {
        throw new Error('perPage must be a whole number, 1 or more')
      }
      return freshsalesUrl(params.domain, '/sales_activities', {
        page: freshsalesPage(params.page),
        per_page: perPage,
      })
    },
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        salesActivities: toArray(data.sales_activities).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_SALES_ACTIVITY_PROPERTIES)
        ),
        total: freshsalesTotal(data.meta),
        nextPage: freshsalesNextPage(data.meta, params?.page, params?.perPage),
      },
    }
  },
  outputs: {
    salesActivities: {
      type: 'array',
      description: 'Sales activities on this page',
      items: { type: 'object', properties: FRESHSALES_SALES_ACTIVITY_PROPERTIES },
    },
    total: TOTAL_OUTPUT,
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
