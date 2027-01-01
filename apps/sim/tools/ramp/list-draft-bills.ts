import type { RampListDraftBillsParams, RampListDraftBillsResponse } from '@/tools/ramp/types'
import { RAMP_DRAFT_BILL_PROPERTIES } from '@/tools/ramp/types'
import {
  appendRampPagination,
  appendRampQuery,
  buildRampHeaders,
  getRampPagination,
  parseRampResponse,
  projectDraftBill,
} from '@/tools/ramp/utils'
import type { ToolConfig } from '@/tools/types'

export const rampListDraftBillsTool: ToolConfig<
  RampListDraftBillsParams,
  RampListDraftBillsResponse
> = {
  id: 'ramp_list_draft_bills',
  name: 'Ramp List Draft Bills',
  description: 'List draft bills in one page in Ramp',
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
      description: 'Filter draft bills by vendor',
    },
    entity_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter draft bills by business entity',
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
    from_created_at: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only draft bills created on or after this ISO 8601 date',
    },
    to_created_at: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only draft bills created on or before this ISO 8601 date',
    },
    from_due_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only draft bills due on or after this ISO 8601 date',
    },
    to_due_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only draft bills due on or before this ISO 8601 date',
    },
    from_issued_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only draft bills issued on or after this ISO 8601 date',
    },
    to_issued_date: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only draft bills issued on or before this ISO 8601 date',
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
        entity_id: params.entity_id,
        invoice_number: params.invoice_number,
        remote_id: params.remote_id,
        from_created_at: params.from_created_at,
        to_created_at: params.to_created_at,
        from_due_date: params.from_due_date,
        to_due_date: params.to_due_date,
        from_issued_date: params.from_issued_date,
        to_issued_date: params.to_issued_date,
      })
      return `https://api.ramp.com/developer/v1/bills/drafts?${query}`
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
      output: { draftBills: data.data.map(projectDraftBill), ...getRampPagination(data) },
    }
  },
  outputs: {
    draftBills: {
      type: 'array',
      description: 'One page of draft bills',
      items: { type: 'object', properties: RAMP_DRAFT_BILL_PROPERTIES },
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
