import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_CONTACT_PROPERTIES } from '@/tools/freshsales/outputs'
import type {
  FreshsalesContactsPageResponse,
  FreshsalesListContactsParams,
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

export const freshsalesListContactsTool: ToolConfig<
  FreshsalesListContactsParams,
  FreshsalesContactsPageResponse
> = {
  id: 'freshsales_list_contacts',
  name: 'Freshsales List Contacts',
  description:
    'List the contacts in a view, 25 per page. Use List Views to find the view ID, such as All Contacts.',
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
      description: 'ID of the contact view to list; List Views gives the IDs',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field to sort by: lead_score, created_at, updated_at, open_deals_amount or last_contacted',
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
      freshsalesUrl(params.domain, `/contacts/view/${freshsalesId(params.viewId, 'viewId')}`, {
        page: freshsalesPage(params.page),
        sort: params.sort?.trim(),
        sort_type: freshsalesSortType(params.sortType),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        contacts: toArray(data.contacts).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_CONTACT_PROPERTIES)
        ),
        total: freshsalesTotal(data.meta),
        nextPage: freshsalesNextPage(data.meta, params?.page),
      },
    }
  },
  outputs: {
    contacts: {
      type: 'array',
      description: 'Contacts on this page',
      items: { type: 'object', properties: FRESHSALES_CONTACT_PROPERTIES },
    },
    total: TOTAL_OUTPUT,
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
