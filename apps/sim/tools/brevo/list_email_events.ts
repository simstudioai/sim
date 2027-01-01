import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_EMAIL_EVENT_PROPERTIES } from '@/tools/brevo/outputs'
import type { BrevoEmailEventsResponse, BrevoListEmailEventsParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoDateRange,
  brevoPageParams,
  brevoPageQuery,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import type { ToolConfig } from '@/tools/types'

const EVENTS = new Set([
  'bounces',
  'hardBounces',
  'softBounces',
  'delivered',
  'spam',
  'requests',
  'opened',
  'clicks',
  'invalid',
  'deferred',
  'blocked',
  'unsubscribed',
  'error',
  'loadedByProxy',
])

/** https://developers.brevo.com/reference/get-email-event-report */
export const brevoListEmailEventsTool: ToolConfig<
  BrevoListEmailEventsParams,
  BrevoEmailEventsResponse
> = {
  id: 'brevo_list_email_events',
  name: 'Brevo List Email Events',
  description:
    'List transactional email events (delivered, opened, clicked, bounced, blocked, spam, unsubscribed and more), newest first. Covers the last 30 days unless dates or a number of days (up to 90) are given.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    event: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only this event: requests, delivered, opened, clicks, hardBounces, softBounces, bounces, spam, invalid, deferred, blocked, unsubscribed, error or loadedByProxy',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only events for this recipient email address',
    },
    messageId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only events for this message ID',
    },
    templateId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only events for emails sent with this template',
    },
    days: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of past days to cover, including today (up to 90). Not with dates',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Start date (YYYY-MM-DD); requires endDate',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'End date (YYYY-MM-DD); requires startDate. The range can be up to 90 days',
    },
    ...brevoPageParams(2500, 5000),
  },
  request: {
    ...BREVO_READ,
    url: (params) => {
      const event = params.event?.trim()
      if (event && !EVENTS.has(event))
        throw new Error(`event must be one of ${[...EVENTS].join(', ')}`)
      const days = parseIntegerParam(params.days, 'days', { min: 1, max: 90 })
      const dates = brevoDateRange(params)
      if (days !== undefined && dates.startDate) {
        throw new Error('Give days or startDate and endDate, not both')
      }
      return brevoUrl('/smtp/statistics/events', {
        event,
        email: params.email?.trim(),
        messageId: params.messageId?.trim(),
        templateId: parseIntegerParam(params.templateId, 'templateId', { min: 1 }),
        days,
        ...dates,
        ...brevoPageQuery(params, 5000),
      })
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      events: toArray(toRecord(await response.json()).events).map((event) =>
        pickBrevo(event, BREVO_EMAIL_EVENT_PROPERTIES)
      ),
    },
  }),
  outputs: {
    events: {
      type: 'array',
      description: 'Events on this page',
      items: { type: 'object', properties: BREVO_EMAIL_EVENT_PROPERTIES },
    },
  },
}
