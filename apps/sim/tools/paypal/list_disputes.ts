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
    'List disputes from the last 180 days, newest first, one page at a time. Filter by creation time or a transaction, state and update time.',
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
        'Deprecated by PayPal: use createTimeAfter. Only disputes created since this time, within the last 180 days. Not with disputedTransactionId',
    },
    createTimeAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only disputes created after this time, such as 2025-01-01T00:00:00.000Z',
    },
    createTimeBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only disputes created before this time, such as 2025-01-31T23:59:59.000Z',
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
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, from 1 to 50 (default 1)',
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
      description:
        'Deprecated by PayPal: use page. nextPageToken from the previous call, to get the next page',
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
        create_time_after: paypalText(params.createTimeAfter),
        create_time_before: paypalText(params.createTimeBefore),
        page: paypalBoundedNumber(params.page, 'page', 1, 50),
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
        hasMore: paypalLinkHref(data.links, 'next') !== null,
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
      description:
        'next_page_token from the next link, or null on the last page or when PayPal pages by page number',
      nullable: true,
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether PayPal returned a next link, so another page follows',
    },
  },
}
