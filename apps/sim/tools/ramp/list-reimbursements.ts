import type {
  RampListReimbursementsParams,
  RampListReimbursementsResponse,
} from '@/tools/ramp/types'
import { RAMP_REIMBURSEMENT_PROPERTIES } from '@/tools/ramp/types'
import {
  appendRampPagination,
  appendRampQuery,
  buildRampHeaders,
  getRampPagination,
  parseRampResponse,
  projectReimbursement,
} from '@/tools/ramp/utils'
import type { ToolConfig } from '@/tools/types'

export const rampListReimbursementsTool: ToolConfig<
  RampListReimbursementsParams,
  RampListReimbursementsResponse
> = {
  id: 'ramp_list_reimbursements',
  name: 'Ramp List Reimbursements',
  description: 'List reimbursements in one page in Ramp',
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
      description: 'Filter by user id',
    },
    reimbursement_state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by reimbursement state.',
    },
    from_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter reimbursements created after this date.',
    },
    to_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter reimbursements created before this date.',
    },
    sync_status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by sync status. Supersedes has_no_sync_commits and sync_ready.',
    },
    direction: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'BUSINESS_TO_USER (default) or USER_TO_BUSINESS for repayments',
    },
    entity_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by business entity',
    },
    trip_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by trip',
    },
    awaiting_approval_by_user_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only reimbursements awaiting approval by this user',
    },
    has_been_approved: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only approved (true) or unapproved (false) reimbursements',
    },
    is_draft: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only drafts (true) or non-drafts (false)',
    },
    from_transaction_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only reimbursements whose underlying transaction is after this ISO 8601 date',
    },
    to_transaction_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only reimbursements whose underlying transaction is before this ISO 8601 date',
    },
    from_submitted_at: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only reimbursements submitted after this ISO 8601 date',
    },
    to_submitted_at: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only reimbursements submitted before this ISO 8601 date',
    },
    updated_after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only reimbursements updated after this ISO 8601 date',
    },
    synced_after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only reimbursements synced after this ISO 8601 date',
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
        state: params.reimbursement_state,
        from_date: params.from_date,
        to_date: params.to_date,
        sync_status: params.sync_status,
        direction: params.direction,
        entity_id: params.entity_id,
        trip_id: params.trip_id,
        awaiting_approval_by_user_id: params.awaiting_approval_by_user_id,
        has_been_approved: params.has_been_approved,
        is_draft: params.is_draft,
        from_transaction_date: params.from_transaction_date,
        to_transaction_date: params.to_transaction_date,
        from_submitted_at: params.from_submitted_at,
        to_submitted_at: params.to_submitted_at,
        updated_after: params.updated_after,
        synced_after: params.synced_after,
      })
      return `https://api.ramp.com/developer/v1/reimbursements?${query}`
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
      output: { reimbursements: data.data.map(projectReimbursement), ...getRampPagination(data) },
    }
  },
  outputs: {
    reimbursements: {
      type: 'array',
      description: 'One page of reimbursements',
      items: { type: 'object', properties: RAMP_REIMBURSEMENT_PROPERTIES },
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
