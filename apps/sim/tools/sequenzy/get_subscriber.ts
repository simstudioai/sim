import { toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  SequenzyGetSubscriberParams,
  SequenzyGetSubscriberResponse,
} from '@/tools/sequenzy/types'
import { SEQUENZY_SUBSCRIBER_DETAIL_PROPERTIES } from '@/tools/sequenzy/types'
import {
  extractSequenzyError,
  mapSequenzySubscriberDetail,
  SEQUENZY_API_BASE,
  sequenzyAuthParams,
  sequenzyHeaders,
  sequenzyOAuth,
} from '@/tools/sequenzy/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const sequenzyGetSubscriberTool: ToolConfig<
  SequenzyGetSubscriberParams,
  SequenzyGetSubscriberResponse
> = {
  id: 'sequenzy_get_subscriber',
  name: 'Sequenzy Get Subscriber',
  description:
    'Retrieve a Sequenzy subscriber by email address, including tags, list memberships, and custom attributes.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,
  oauth: sequenzyOAuth,

  params: {
    ...sequenzyAuthParams,
    email: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Subscriber email address to look up',
    },
  },

  request: {
    url: (params) =>
      `${SEQUENZY_API_BASE}/subscribers/${safeUrlPathSegment(params.email.trim(), 'email')}`,
    method: 'GET',
    headers: (params) => sequenzyHeaders(params.accessToken),
  },

  transformResponse: async (response: Response): Promise<SequenzyGetSubscriberResponse> => {
    const data = toRecord(await response.json())
    const rawSubscriber = toRecordOrNull(data.subscriber)

    if (data.success !== true || !rawSubscriber) {
      return {
        success: false,
        output: {
          success: false,
          subscriber: mapSequenzySubscriberDetail(null),
        },
        error: extractSequenzyError(data, 'Subscriber not found'),
      }
    }

    return {
      success: true,
      output: {
        success: true,
        subscriber: mapSequenzySubscriberDetail(rawSubscriber),
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the subscriber lookup succeeded' },
    subscriber: {
      type: 'json',
      description: 'Detailed subscriber profile',
      properties: SEQUENZY_SUBSCRIBER_DETAIL_PROPERTIES,
    },
  },
}
