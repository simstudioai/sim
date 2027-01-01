import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_EVENT_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoEventResponse, KlaviyoGetEventParams } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoEvent,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_event */
export const klaviyoGetEventTool: ToolConfig<KlaviyoGetEventParams, KlaviyoEventResponse> = {
  id: 'klaviyo_get_event',
  name: 'Klaviyo Get Event',
  description:
    'Get a Klaviyo event by ID with its properties and the IDs of its profile and metric.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    eventId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Klaviyo event ID',
    },
  },
  request: {
    url: (params) => klaviyoUrl(`/events/${safeUrlPathSegment(params.eventId, 'eventId')}`),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { event: mapKlaviyoEvent(await readKlaviyoData(response)) },
  }),
  outputs: {
    event: { type: 'json', description: 'The event', properties: KLAVIYO_EVENT_PROPERTIES },
  },
}
