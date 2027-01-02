import { toRecord } from '@sim/utils/object'
import { FRESHDESK_COMPANY_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskFilterCompaniesResponse,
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

export const freshdeskFilterCompaniesTool: ToolConfig<
  FreshdeskSearchParams,
  FreshdeskFilterCompaniesResponse
> = {
  id: 'freshdesk_filter_companies',
  name: 'Freshdesk Filter Companies',
  description:
    'Find companies with a filter query on company fields and custom fields. Deleted companies are left out, and new changes take a few minutes to show.',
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
        "Filter query of at most 512 characters, such as domain:'acme.com' or created_at:>'2026-01-31'. Fields: domain, created_at, updated_at, and custom fields by name",
    },
    ...FRESHDESK_SEARCH_PAGE_PARAM,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/search/companies', {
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
        companies: mapFreshdeskList(data.results, FRESHDESK_COMPANY_PROPERTIES),
        total,
        nextPage: freshdeskSearchNextPage(total, params?.page),
      },
    }
  },
  outputs: {
    companies: {
      type: 'array',
      description: 'Matching companies on this page',
      items: { type: 'object', properties: FRESHDESK_COMPANY_PROPERTIES },
    },
    total: { type: 'number', description: 'Number of matching companies', nullable: true },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
