import { filterUndefined } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoAcceptedResponse, KlaviyoCreateEventParams } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoOptionalText,
  klaviyoTrimmed,
  klaviyoUrl,
} from '@/tools/klaviyo/utils'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/**
 * The body of a Create Event request.
 * @see https://developers.klaviyo.com/en/reference/create_event
 */
function buildEventBody(params: KlaviyoCreateEventParams): Record<string, unknown> {
  const metricName = klaviyoTrimmed(params.metricName)
  if (!metricName) throw new Error('metricName is required')
  const profileId = klaviyoOptionalText(params.profileId)
  const email = klaviyoOptionalText(params.email)
  const phoneNumber = klaviyoOptionalText(params.phoneNumber)
  const externalId = klaviyoOptionalText(params.externalId)
  if (!profileId && !email && !phoneNumber && !externalId) {
    throw new Error('Give a profile ID, email, phone number, or external ID for the event')
  }
  return {
    data: {
      type: 'event',
      attributes: filterUndefined({
        properties: parseJsonObjectParam(params.properties, 'properties') ?? {},
        time: klaviyoOptionalText(params.time),
        value: typeof params.value === 'number' ? params.value : undefined,
        value_currency: klaviyoOptionalText(params.valueCurrency),
        unique_id: klaviyoOptionalText(params.uniqueId),
        backfill: typeof params.backfill === 'boolean' ? params.backfill : undefined,
        metric: { data: { type: 'metric', attributes: { name: metricName } } },
        profile: {
          data: filterUndefined({
            type: 'profile',
            id: profileId,
            attributes: filterUndefined({
              email,
              phone_number: phoneNumber,
              external_id: externalId,
              properties: parseJsonObjectParam(params.profileProperties, 'profileProperties'),
            }),
          }),
        },
      }),
    },
  }
}

/** @see https://developers.klaviyo.com/en/reference/create_event */
export const klaviyoCreateEventTool: ToolConfig<KlaviyoCreateEventParams, KlaviyoAcceptedResponse> =
  {
    id: 'klaviyo_create_event',
    name: 'Klaviyo Create Event',
    description:
      "Track an event (such as Placed Order or Viewed Product) for a profile, creating the profile if it doesn't exist. Events can trigger flows. Klaviyo processes the event asynchronously.",
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
    oauth: KLAVIYO_OAUTH,
    params: {
      ...KLAVIYO_ACCESS_TOKEN_PARAM,
      metricName: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Name of the event metric (e.g. Placed Order), under 128 characters',
      },
      properties: {
        type: 'json',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Event properties as a JSON object (at most 400 properties), e.g. {"ProductName": "Winnie the Pooh", "ProductID": 1111}',
      },
      profileId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Klaviyo profile ID of the person',
      },
      email: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Email address of the person',
      },
      phoneNumber: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Phone number of the person in E.164 format',
      },
      externalId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your ID for the person in an external system',
      },
      profileProperties: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description: 'Custom properties to set on the profile, as a JSON object',
      },
      time: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'When the event happened, in ISO 8601 (after 1990, at most a year ahead). Defaults to when Klaviyo receives it.',
      },
      value: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Monetary value of the event, such as an order total',
      },
      valueCurrency: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'ISO 4217 currency code of the value (e.g. USD)',
      },
      uniqueId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Unique event ID; a repeat for the same profile and metric is recorded only once',
      },
      backfill: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Record the event without triggering flows, for historical backfills',
      },
    },
    request: {
      url: () => klaviyoUrl('/events'),
      method: 'POST',
      headers: (params) => klaviyoHeaders(params.accessToken),
      body: buildEventBody,
    },
    transformResponse: async () => ({ success: true, output: { accepted: true } }),
    outputs: {
      accepted: {
        type: 'boolean',
        description: 'Klaviyo accepted the event for processing',
      },
    },
  }
