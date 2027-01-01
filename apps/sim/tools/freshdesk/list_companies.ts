import { FRESHDESK_COMPANY_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskCompaniesResponse,
  FreshdeskListCompaniesParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_PAGE_PARAMS,
  FRESHDESK_READ,
  freshdeskNextPage,
  freshdeskPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListCompaniesTool: ToolConfig<
  FreshdeskListCompaniesParams,
  FreshdeskCompaniesResponse
> = {
  id: 'freshdesk_list_companies',
  name: 'Freshdesk List Companies',
  description: 'List companies, optionally only those updated since a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    updatedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only companies updated since this time (ISO 8601)',
    },
    ...FRESHDESK_PAGE_PARAMS,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/companies', {
        updated_since: params.updatedSince?.trim(),
        ...freshdeskPage(params),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      companies: mapFreshdeskList(await response.json(), FRESHDESK_COMPANY_PROPERTIES),
      nextPage: freshdeskNextPage(response),
    },
  }),
  outputs: {
    companies: {
      type: 'array',
      description: 'Companies on this page',
      items: { type: 'object', properties: FRESHDESK_COMPANY_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
