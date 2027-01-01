import type { RampListBillsParams, RampListBillsResponse } from '@/tools/ramp/types'
import { RAMP_BILL_PROPERTIES } from '@/tools/ramp/types'
import {
  appendRampPagination,
  appendRampQuery,
  buildRampHeaders,
  getRampPagination,
  parseRampResponse,
  projectBill,
} from '@/tools/ramp/utils'
import type { ToolConfig } from '@/tools/types'

export const rampListBillsTool: ToolConfig<RampListBillsParams, RampListBillsResponse> = {
  id: 'ramp_list_bills',
  name: 'Ramp List Bills',
  description: 'List bills in one page in Ramp',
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
    vendor_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter bills by vendor.',
    },
    payment_status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'List bills of the provided payment status.',
    },
    approval_status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'List bills of the provided bill approval status. Note that this is separate from the approval status for payment release.',
    },
    from_due_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Shows only bills with a due_at on or after this date. This parameter should be provided as a datetime string that conforms to ISO 8601',
    },
    to_due_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Shows only bills with a due_at on or before this date. This parameter should be provided as a datetime string that conforms to ISO 8601',
    },
    entity_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by business entity',
    },
    invoice_number: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by exact invoice number',
    },
    remote_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by exact remote (ERP) ID',
    },
    bill_sync_status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by sync status: BILL_AND_PAYMENT_SYNCED, BILL_SYNCED, or NOT_SYNCED',
    },
    sync_ready: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills ready to sync to the ERP (when true)',
    },
    is_archived: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return archived (deleted) bills instead of active bills',
    },
    from_created_at: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills created on or after this ISO 8601 date',
    },
    to_created_at: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills created on or before this ISO 8601 date',
    },
    from_issued_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills issued on or after this ISO 8601 date',
    },
    to_issued_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills issued on or before this ISO 8601 date',
    },
    from_paid_at: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills paid on or after this ISO 8601 date',
    },
    to_paid_at: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills paid on or before this ISO 8601 date',
    },
    min_amount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills with an amount greater than or equal to this value',
    },
    max_amount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only bills with an amount less than or equal to this value',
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
        vendor_id: params.vendor_id,
        payment_status: params.payment_status,
        approval_status: params.approval_status,
        from_due_date: params.from_due_date,
        to_due_date: params.to_due_date,
        entity_id: params.entity_id,
        invoice_number: params.invoice_number,
        remote_id: params.remote_id,
        sync_status: params.bill_sync_status,
        sync_ready: params.sync_ready,
        is_archived: params.is_archived,
        from_created_at: params.from_created_at,
        to_created_at: params.to_created_at,
        from_issued_date: params.from_issued_date,
        to_issued_date: params.to_issued_date,
        from_paid_at: params.from_paid_at,
        to_paid_at: params.to_paid_at,
        min_amount: params.min_amount,
        max_amount: params.max_amount,
      })
      return `https://api.ramp.com/developer/v1/bills?${query}`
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
      output: { bills: data.data.map(projectBill), ...getRampPagination(data) },
    }
  },
  outputs: {
    bills: {
      type: 'array',
      description: 'One page of bills',
      items: { type: 'object', properties: RAMP_BILL_PROPERTIES },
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
