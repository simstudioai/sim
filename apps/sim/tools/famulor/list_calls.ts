import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FamulorListCallsParams, FamulorListCallsResponse } from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_CALL_OUTPUT_PROPERTIES,
  FAMULOR_OAUTH,
  FAMULOR_PAGINATION_OUTPUT,
  FAMULOR_READ_RETRY,
  famulorHeaders,
  famulorUrl,
  mapFamulorCall,
  mapFamulorPagination,
  optionalText,
  parseFamulorBoolean,
  parseFamulorInteger,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'

export const famulorListCallsTool: ToolConfig<FamulorListCallsParams, FamulorListCallsResponse> = {
  id: 'famulor_list_calls',
  name: 'Famulor List Calls',
  description:
    'List calls in the Famulor workspace with filters for assistant, campaign, status, direction, time range, sentiment, success, and transcript search.',
  version: '1.0.0',
  effect: 'read',
  oauth: FAMULOR_OAUTH,
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...FAMULOR_AUTH_PARAMS,
    assistantId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only calls of this assistant',
    },
    campaignId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only calls of this campaign',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'queued, ringing, in_progress, completed, failed, no_answer, or busy',
    },
    direction: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'inbound, outbound, or web',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'created_at (default) or updated_at, newest first. Use updated_at when polling completed calls',
    },
    from: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only calls created at or after this ISO 8601 date or datetime',
    },
    to: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only calls created at or before this ISO 8601 date or datetime',
    },
    sentiment: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'positive, neutral, or negative',
    },
    success: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by the post-call success verdict',
    },
    q: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Case-insensitive search across the transcript and summary',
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
      famulorUrl(params, '/calls', {
        assistant_id: optionalText(params.assistantId),
        campaign_id: optionalText(params.campaignId),
        status: optionalText(params.status),
        direction: optionalText(params.direction),
        sort: optionalText(params.sort),
        from: optionalText(params.from),
        to: optionalText(params.to),
        sentiment: optionalText(params.sentiment),
        success: parseFamulorBoolean(params.success, 'Success'),
        q: optionalText(params.q),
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
        calls: toArray(body.data).map(mapFamulorCall),
        pagination: mapFamulorPagination(body),
      },
    }
  },

  outputs: {
    calls: {
      type: 'array',
      description: 'Calls on this page',
      items: { type: 'object', properties: FAMULOR_CALL_OUTPUT_PROPERTIES },
    },
    pagination: FAMULOR_PAGINATION_OUTPUT,
  },
}
