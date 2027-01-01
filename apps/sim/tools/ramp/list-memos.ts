import type { RampListMemosParams, RampListMemosResponse } from '@/tools/ramp/types'
import { RAMP_MEMO_PROPERTIES } from '@/tools/ramp/types'
import {
  appendRampPagination,
  appendRampQuery,
  buildRampHeaders,
  getRampPagination,
  parseRampResponse,
  projectMemo,
} from '@/tools/ramp/utils'
import type { ToolConfig } from '@/tools/types'

export const rampListMemosTool: ToolConfig<RampListMemosParams, RampListMemosResponse> = {
  id: 'ramp_list_memos',
  name: 'Ramp List Memos',
  description: 'List transaction memos in one page in Ramp',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'ramp' },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Ramp OAuth access token',
    },
    user_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter memos by user',
    },
    card_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter memos by card',
    },
    department_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter memos by department',
    },
    location_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter memos by location',
    },
    manager_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter memos by manager',
    },
    merchant_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter memos by merchant',
    },
    from_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only memos for transactions after this ISO 8601 date',
    },
    to_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only memos for transactions before this ISO 8601 date',
    },
    start: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Next cursor from the previous response',
    },
    page_size: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 2 to 100 (default 20)',
    },
  },
  request: {
    url: (params) => {
      const query = new URLSearchParams()
      appendRampPagination(query, params)
      appendRampQuery(query, {
        user_id: params.user_id,
        card_id: params.card_id,
        department_id: params.department_id,
        location_id: params.location_id,
        manager_id: params.manager_id,
        merchant_id: params.merchant_id,
        from_date: params.from_date,
        to_date: params.to_date,
      })
      return `https://api.ramp.com/developer/v1/memos?${query}`
    },
    method: 'GET',
    headers: (params) => buildRampHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = await parseRampResponse(response)
    if (!Array.isArray(data.data)) throw new Error('Ramp returned an invalid list response')
    if (data.data.length > 100) throw new Error('Ramp returned more than 100 results in one page')
    return {
      success: true,
      output: { memos: data.data.map(projectMemo), ...getRampPagination(data) },
    }
  },
  outputs: {
    memos: {
      type: 'array',
      description: 'One page of memos; id is the transaction id',
      items: { type: 'object', properties: RAMP_MEMO_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Pass this cursor as start to fetch the next page',
      nullable: true,
    },
    nextPageUrl: {
      type: 'string',
      description: 'Ramp URL for the next page, or null on the last page',
      nullable: true,
    },
  },
}
