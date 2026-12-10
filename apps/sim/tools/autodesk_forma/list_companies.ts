import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_OAUTH,
  AUTODESK_REGION_PARAM,
  autodeskApiUrl,
} from '@/tools/autodesk/shared'
import {
  COMPANY_PROPERTIES,
  NEXT_OFFSET_OUTPUT,
  PAGINATION_OUTPUT,
} from '@/tools/autodesk_forma/outputs'
import { FORMA_HUB_PARAMS, FORMA_OFFSET_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaListCompaniesParams,
  AutodeskFormaListCompaniesResponse,
} from '@/tools/autodesk_forma/types'
import {
  adminHeaders,
  mapCompany,
  mapPagination,
  nextOffset,
  optionalNumber,
  pageResults,
  toFormaAccountId,
  withQuery,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaListCompaniesTool: ToolConfig<
  AutodeskFormaListCompaniesParams,
  AutodeskFormaListCompaniesResponse
> = {
  id: 'autodesk_forma_list_companies',
  name: 'Autodesk Forma List Companies',
  description:
    'List the companies in an Autodesk Construction Cloud or BIM 360 account, with filters and paging.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
    region: AUTODESK_REGION_PARAM,
    ...FORMA_HUB_PARAMS,
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company name to match (how it matches is set by Name Match)',
    },
    trade: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Trade to match (e.g., Concrete)',
    },
    filterTextMatch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How Name and Trade match: contains (default), startsWith, endsWith, or equals',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sort fields with asc or desc (e.g., "name asc"). Fields: name, trade, erpId, taxId, status, createdAt, updatedAt, projectSize, userSize',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum companies to return, 1-200 (default 20)',
    },
    ...FORMA_OFFSET_PARAMS,
  },

  request: {
    url: (params) =>
      withQuery(
        autodeskApiUrl(
          `/construction/admin/v1/accounts/${encodeURIComponent(toFormaAccountId(params.hubId))}/companies`
        ),
        {
          'filter[name]': params.name,
          'filter[trade]': params.trade,
          filterTextMatch: params.filterTextMatch,
          sort: params.sort,
          limit: optionalNumber(params.limit, 'Limit'),
          offset: optionalNumber(params.offset, 'Offset'),
        }
      ),
    method: 'GET',
    headers: (params) => adminHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const companies = pageResults(data).map(mapCompany)
    const pagination = mapPagination(data)
    return {
      success: true,
      output: { companies, pagination, nextOffset: nextOffset(pagination, companies.length) },
    }
  },

  outputs: {
    companies: {
      type: 'array',
      description: 'Companies on this page',
      items: { type: 'object', properties: COMPANY_PROPERTIES },
    },
    pagination: PAGINATION_OUTPUT,
    nextOffset: NEXT_OFFSET_OUTPUT,
  },
}
