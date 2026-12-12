import type { RipplingListLeaveRequestsParams } from '@/tools/rippling/types'
import { LEAVE_REQUEST_OUTPUT_PROPERTIES } from '@/tools/rippling/types'
import { nextCursorFromLink, pickOutputFields } from '@/tools/rippling/utils'
import { RIPPLING_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const ripplingListLeaveRequestsTool: ToolConfig<RipplingListLeaveRequestsParams> = {
  id: 'rippling_list_leave_requests',
  name: 'Rippling List Leave Requests',
  description:
    'List time-off requests with their status, dates, and leave type. Needs the leave-requests.read scope.',
  version: '1.0.0',
  effect: 'read',
  oauth: RIPPLING_CREDENTIAL_OAUTH,
  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Rippling API key',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Filter on worker_id, requester_id, reviewer_id, status, leave_policy_id, or leave_type_id (e.g. status eq 'APPROVED')",
    },
    expand: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated objects to expand, up to 10: worker, requester, reviewer, leave_type, or a nested field such as worker.manager',
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sort by id, created_at, or updated_at; append " desc" for descending (e.g. updated_at desc)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, 1-100 (default 50)',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination cursor: the nextCursor output of the previous page',
    },
  },
  request: {
    url: (params) => {
      const query = new URLSearchParams()
      if (params.filter) query.set('filter', params.filter)
      if (params.expand) query.set('expand', params.expand)
      if (params.orderBy) query.set('order_by', params.orderBy)
      if (params.limit != null) query.set('limit', String(params.limit))
      if (params.cursor) query.set('cursor', params.cursor)
      const qs = query.toString()
      return `https://rest.ripplingapis.com/leave-requests/${qs ? `?${qs}` : ''}`
    },
    method: 'GET',
    headers: (params) => ({ Authorization: `Bearer ${params.apiKey}`, Accept: 'application/json' }),
  },
  transformResponse: async (response: Response) => {
    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Rippling API error (${response.status}): ${errorText}`)
    }
    const data = await response.json()
    const results = data.results ?? []
    return {
      success: true,
      output: {
        leaveRequests: results.map((item: Record<string, unknown>) => ({
          ...pickOutputFields(item, LEAVE_REQUEST_OUTPUT_PROPERTIES),
          days_take_off: Array.isArray(item.days_take_off) ? item.days_take_off : [],
        })),
        totalCount: results.length,
        nextLink: (data.next_link as string) ?? null,
        nextCursor: nextCursorFromLink(data.next_link),
        __meta: data.__meta ?? null,
      },
    }
  },
  outputs: {
    leaveRequests: {
      type: 'array',
      description: 'Leave requests',
      items: { type: 'object', properties: LEAVE_REQUEST_OUTPUT_PROPERTIES },
    },
    totalCount: { type: 'number', description: 'Number of items returned' },
    nextLink: { type: 'string', description: 'Link to next page of results', optional: true },
    nextCursor: {
      type: 'string',
      description:
        'Cursor for the next page; pass it back as the cursor param (null on the last page)',
      optional: true,
      nullable: true,
    },
    __meta: { type: 'json', description: 'Metadata including redacted_fields', optional: true },
  },
}
