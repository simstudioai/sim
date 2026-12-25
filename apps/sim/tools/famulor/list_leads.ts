import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FamulorListLeadsParams, FamulorListLeadsResponse } from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_LEAD_OUTPUT_PROPERTIES,
  FAMULOR_OAUTH,
  FAMULOR_PAGINATION_OUTPUT,
  FAMULOR_READ_RETRY,
  famulorHeaders,
  famulorUrl,
  mapFamulorLead,
  mapFamulorPagination,
  optionalText,
  parseFamulorBoolean,
  parseFamulorInteger,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'

export const famulorListLeadsTool: ToolConfig<FamulorListLeadsParams, FamulorListLeadsResponse> = {
  id: 'famulor_list_leads',
  name: 'Famulor List Leads',
  description:
    'List Famulor Audience contacts across all campaigns, optionally filtered by search text, campaign, or Do-Not-Call status.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
    search: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Search contact name, phone, or email',
    },
    campaignId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Campaign ID, or "none" for contacts without a campaign',
    },
    dnc: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'True returns only Do-Not-Call contacts, false excludes them',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 200. Defaults to 50',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to skip. Defaults to 0',
    },
  },

  request: {
    url: (params) =>
      famulorUrl(params, '/leads', {
        search: optionalText(params.search),
        campaign_id: optionalText(params.campaignId),
        dnc: parseFamulorBoolean(params.dnc, 'Do Not Call'),
        limit: parseFamulorInteger(params.limit, 'Limit', { min: 1, max: 200 }),
        offset: parseFamulorInteger(params.offset, 'Offset', { min: 0 }),
      }),
    method: 'GET',
    headers: (params) => famulorHeaders(params.accessToken),
    retry: FAMULOR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const body = toRecord(await response.json())
    return {
      success: true,
      output: {
        leads: toArray(body.data).map(mapFamulorLead),
        pagination: mapFamulorPagination(body),
      },
    }
  },

  outputs: {
    leads: {
      type: 'array',
      description: 'Contacts on this page',
      items: { type: 'object', properties: FAMULOR_LEAD_OUTPUT_PROPERTIES },
    },
    pagination: FAMULOR_PAGINATION_OUTPUT,
  },
}
