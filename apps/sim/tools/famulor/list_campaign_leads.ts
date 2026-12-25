import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  FamulorListCampaignLeadsParams,
  FamulorListLeadsResponse,
} from '@/tools/famulor/types'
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
  parseFamulorInteger,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const famulorListCampaignLeadsTool: ToolConfig<
  FamulorListCampaignLeadsParams,
  FamulorListLeadsResponse
> = {
  id: 'famulor_list_campaign_leads',
  name: 'Famulor List Campaign Leads',
  description:
    'List the leads of one Famulor campaign, newest first, with their derived display status.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
    campaignId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the campaign',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'pending, queued, calling, completed, failed, no_answer, busy, or do_not_call',
    },
    displayStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'created, processing, rescheduled, max_retries, completed, or dnc. Wins over Status when both are set',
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
      famulorUrl(
        params,
        `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}/leads`,
        {
          status: optionalText(params.status),
          display_status: optionalText(params.displayStatus),
          limit: parseFamulorInteger(params.limit, 'Limit', { min: 1, max: 200 }),
          offset: parseFamulorInteger(params.offset, 'Offset', { min: 0 }),
        }
      ),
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
      description: 'Campaign leads on this page',
      items: { type: 'object', properties: FAMULOR_LEAD_OUTPUT_PROPERTIES },
    },
    pagination: FAMULOR_PAGINATION_OUTPUT,
  },
}
