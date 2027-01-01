import { PAYPAL_DISPUTE_SUMMARY_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalDisputeListResponse, PaypalListDisputesParams } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalBoundedNumber,
  paypalLinkHref,
  paypalList,
  paypalText,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

/** PayPal puts the next page token in the `next` HATEOAS link rather than the body. */
function nextPageToken(links: unknown): string | null {
  const href = paypalLinkHref(links, 'next')
  if (!href) return null
  try {
    return new URL(href).searchParams.get('next_page_token')
  } catch {
    return null
  }
}

export const paypalListDisputesTool: ToolConfig<
  PaypalListDisputesParams,
  PaypalDisputeListResponse
> = {
  id: 'paypal_list_disputes',
  name: 'PayPal List Disputes',
  description:
    'List disputes from the last 180 days, one page at a time. Filter by creation time or a transaction, state and update time.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    startTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only disputes created since this time, within the last 180 days, such as 2025-01-01T00:00:00.000Z. Not with disputedTransactionId',
    },
    disputedTransactionId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only disputes on this transaction ID. Not with startTime',
    },
    disputeState: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only these states, comma-separated: OPEN_INQUIRIES, REQUIRED_ACTION, REQUIRED_OTHER_PARTY_ACTION, UNDER_PAYPAL_REVIEW, APPEALABLE, RESOLVED',
    },
    updateTimeAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only disputes updated after this time, within the last 180 days',
    },
    updateTimeBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only disputes updated before this time, within the last 180 days',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Disputes per page, from 1 to 50 (default 10)',
    },
    nextPageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextPageToken from the previous call, to get the next page',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) => {
      const startTime = paypalText(params.startTime)
      const disputedTransactionId = paypalText(params.disputedTransactionId)
      if (startTime && disputedTransactionId) {
        throw new Error('Give startTime or disputedTransactionId, not both')
      }
      return paypalUrl(params.domain, '/v1/customer/disputes', {
        start_time: startTime,
        disputed_transaction_id: disputedTransactionId,
        dispute_state: paypalList(params.disputeState)
          ?.map((state) => state.toUpperCase())
          .join(','),
        update_time_after: paypalText(params.updateTimeAfter),
        update_time_before: paypalText(params.updateTimeBefore),
        page_size: paypalBoundedNumber(params.pageSize, 'pageSize', 1, 50),
        next_page_token: paypalText(params.nextPageToken),
      })
    },
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        disputes: pickPaypalList(data.items, PAYPAL_DISPUTE_SUMMARY_PROPERTIES),
        nextPageToken: nextPageToken(data.links),
      },
    }
  },
  outputs: {
    disputes: {
      type: 'array',
      description: 'Disputes on this page',
      items: { type: 'object', properties: PAYPAL_DISPUTE_SUMMARY_PROPERTIES },
    },
    nextPageToken: {
      type: 'string',
      description: 'Token for the next page, or null on the last page',
      nullable: true,
    },
  },
}
