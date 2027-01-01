import type { RampListTransactionsParams, RampListTransactionsResponse } from '@/tools/ramp/types'
import { RAMP_TRANSACTION_PROPERTIES } from '@/tools/ramp/types'
import {
  appendRampPagination,
  appendRampQuery,
  buildRampHeaders,
  getRampPagination,
  getRampTotalCount,
  parseRampResponse,
  projectTransaction,
} from '@/tools/ramp/utils'
import type { ToolConfig } from '@/tools/types'

const RAMP_TRANSACTION_ORDER_FLAGS = new Set(['date_asc', 'date_desc', 'amount_asc', 'amount_desc'])

export const rampListTransactionsTool: ToolConfig<
  RampListTransactionsParams,
  RampListTransactionsResponse
> = {
  id: 'ramp_list_transactions',
  name: 'Ramp List Transactions',
  description: 'List transactions in one page in Ramp',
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
      description: 'Filter by user.',
    },
    department_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by department.',
    },
    from_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter for transactions with a `user_transaction_time` after the given date, in ISO8601 format.',
    },
    to_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter for transactions with a `user_transaction_time` before the given date, in ISO8601 format.',
    },
    transaction_state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Filter by transaction state. If set to 'ALL', all transactions including 'DECLINED' will be listed.",
    },
    sync_status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter for transactions by sync status. If set, it supersedes sync_ready and has_no_sync_commits',
    },
    entity_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by business entity',
    },
    location_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by location',
    },
    merchant_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by merchant',
    },
    card_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by card',
    },
    spend_program_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by spend program',
    },
    statement_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by statement',
    },
    trip_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by trip',
    },
    transaction_approval_status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter by approval status: AWAITING_EMPLOYEE, AWAITING_EMPLOYEE_CHANGES_REQUESTED, AWAITING_EMPLOYEE_MISSING_ITEMS, AWAITING_EMPLOYEE_REPAYMENT_FAILED, AWAITING_EMPLOYEE_REPAYMENT_REQUESTED, AWAITING_REVIEWER, or FULLY_APPROVED',
    },
    awaiting_approval_by_user_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transactions awaiting approval by this user',
    },
    has_been_approved: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only approved (true) or unapproved (false) transactions',
    },
    all_requirements_met_and_approved: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only transactions that are fully approved with every cardholder requirement (receipts, memos, tracking categories) met (true), or not (false)',
    },
    requires_memo: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transactions that require a memo but have none (can only be true)',
    },
    has_no_sync_commits: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transactions not yet synced to the ERP',
    },
    synced_after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transactions synced after this ISO 8601 date',
    },
    min_amount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transactions larger than this US dollar amount',
    },
    max_amount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transactions smaller than this US dollar amount',
    },
    order_by: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order: date_asc, date_desc, amount_asc, or amount_desc',
    },
    include_count: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return totalCount (capped at 10,000); adds latency',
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
        department_id: params.department_id,
        from_date: params.from_date,
        to_date: params.to_date,
        state: params.transaction_state,
        sync_status: params.sync_status,
        entity_id: params.entity_id,
        location_id: params.location_id,
        merchant_id: params.merchant_id,
        card_id: params.card_id,
        spend_program_id: params.spend_program_id,
        statement_id: params.statement_id,
        trip_id: params.trip_id,
        approval_status: params.transaction_approval_status,
        awaiting_approval_by_user_id: params.awaiting_approval_by_user_id,
        has_been_approved: params.has_been_approved,
        all_requirements_met_and_approved: params.all_requirements_met_and_approved,
        requires_memo: params.requires_memo,
        has_no_sync_commits: params.has_no_sync_commits,
        synced_after: params.synced_after,
        min_amount: params.min_amount,
        max_amount: params.max_amount,
        include_count: params.include_count,
      })
      const orderFlag = params.order_by?.trim()
      if (orderFlag) {
        if (!RAMP_TRANSACTION_ORDER_FLAGS.has(orderFlag)) {
          throw new Error('order_by must be date_asc, date_desc, amount_asc, or amount_desc')
        }
        query.set(`order_by_${orderFlag}`, 'true')
      }
      return `https://api.ramp.com/developer/v1/transactions?${query}`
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
      output: {
        transactions: data.data.map(projectTransaction),
        ...getRampPagination(data),
        totalCount: getRampTotalCount(data),
      },
    }
  },
  outputs: {
    transactions: {
      type: 'array',
      description: 'One page of transactions',
      items: { type: 'object', properties: RAMP_TRANSACTION_PROPERTIES },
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
    totalCount: {
      type: 'number',
      description: 'Total matching transactions (at most 10,000), when include_count is set',
      nullable: true,
    },
  },
}
