import { toRecord } from '@sim/utils/object'
import { FRESHDESK_CONTACT_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskFilterContactsResponse,
  FreshdeskSearchParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  FRESHDESK_SEARCH_PAGE_PARAM,
  freshdeskQuery,
  freshdeskSearchNextPage,
  freshdeskSearchPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskFilterContactsTool: ToolConfig<
  FreshdeskSearchParams,
  FreshdeskFilterContactsResponse
> = {
  id: 'freshdesk_filter_contacts',
  name: 'Freshdesk Filter Contacts',
  description:
    'Find contacts with a filter query on contact fields and custom fields. Deleted contacts are left out, and new changes take a few minutes to show.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Filter query of at most 512 characters, such as active:true AND company_id:2331. Fields: active, company_id, twitter_id, email, phone, mobile, tag, language, time_zone, created_at, updated_at, and custom fields by name',
    },
    ...FRESHDESK_SEARCH_PAGE_PARAM,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/search/contacts', {
        query: freshdeskQuery(params.query),
        page: freshdeskSearchPage(params.page),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const total = typeof data.total === 'number' ? data.total : null
    return {
      success: true,
      output: {
        contacts: mapFreshdeskList(data.results, FRESHDESK_CONTACT_PROPERTIES),
        total,
        nextPage: freshdeskSearchNextPage(total, params?.page),
      },
    }
  },
  outputs: {
    contacts: {
      type: 'array',
      description: 'Matching contacts on this page',
      items: { type: 'object', properties: FRESHDESK_CONTACT_PROPERTIES },
    },
    total: { type: 'number', description: 'Number of matching contacts', nullable: true },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
