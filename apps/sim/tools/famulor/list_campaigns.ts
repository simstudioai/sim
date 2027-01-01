import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  FamulorListCampaignsParams,
  FamulorListCampaignsResponse,
} from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_CAMPAIGN_OUTPUT_PROPERTIES,
  FAMULOR_OAUTH,
  FAMULOR_PAGINATION_OUTPUT,
  FAMULOR_READ_RETRY,
  famulorHeaders,
  famulorUrl,
  mapFamulorCampaign,
  mapFamulorPagination,
  optionalText,
  parseFamulorInteger,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'

export const famulorListCampaignsTool: ToolConfig<
  FamulorListCampaignsParams,
  FamulorListCampaignsResponse
> = {
  id: 'famulor_list_campaigns',
  name: 'Famulor List Campaigns',
  description: 'List Famulor campaigns (call, WhatsApp, SMS), optionally filtered by status.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'draft, running, paused, completed, or archived',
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
      famulorUrl(params, '/campaigns', {
        status: optionalText(params.status),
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
        campaigns: toArray(body.data).map(mapFamulorCampaign),
        pagination: mapFamulorPagination(body),
      },
    }
  },

  outputs: {
    campaigns: {
      type: 'array',
      description: 'Campaigns on this page',
      items: { type: 'object', properties: FAMULOR_CAMPAIGN_OUTPUT_PROPERTIES },
    },
    pagination: FAMULOR_PAGINATION_OUTPUT,
  },
}
