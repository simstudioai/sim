import { toRecord, toRecordOrNull } from '@sim/utils/object'
import { dryRunId } from '@/tools/dry-run'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  SequenzyTriggerEventParams,
  SequenzyTriggerEventResponse,
} from '@/tools/sequenzy/types'
import { SEQUENZY_EVENT_SUBSCRIBER_PROPERTIES } from '@/tools/sequenzy/types'
import {
  extractSequenzyError,
  mapSequenzyEventSubscriber,
  parseSequenzyJsonObject,
  SEQUENZY_API_BASE,
  sequenzyAuthParams,
  sequenzyHeaders,
  sequenzyOAuth,
} from '@/tools/sequenzy/utils'
import type { ToolConfig } from '@/tools/types'

/** Builds and validates the JSON body for `POST /api/v1/subscribers/events`. */
function buildSequenzyTriggerEventBody(
  params: SequenzyTriggerEventParams
): Record<string, unknown> {
  const event = params.event?.trim()
  if (!event) {
    throw new Error('Event name is required')
  }

  const email = params.email?.trim()
  const externalId = params.externalId?.trim()
  if (!email && !externalId) {
    throw new Error('Provide either email or externalId to identify the subscriber')
  }

  const payload: Record<string, unknown> = { event }
  if (email) payload.email = email
  if (externalId) payload.externalId = externalId

  const eventId = params.eventId?.trim()
  if (eventId) payload.eventId = eventId

  const properties = parseSequenzyJsonObject(params.properties, 'properties')
  if (properties) payload.properties = properties

  const firstName = params.firstName?.trim()
  if (firstName) payload.firstName = firstName

  const lastName = params.lastName?.trim()
  if (lastName) payload.lastName = lastName

  const occurredAt = params.occurredAt?.trim()
  if (occurredAt) payload.occurredAt = occurredAt

  return payload
}

export const sequenzyTriggerEventTool: ToolConfig<
  SequenzyTriggerEventParams,
  SequenzyTriggerEventResponse
> = {
  id: 'sequenzy_trigger_event',
  name: 'Sequenzy Trigger Event',
  description:
    'Trigger a custom event for a Sequenzy subscriber to start event-based sequences and record timeline activity.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,
  oauth: sequenzyOAuth,

  params: {
    ...sequenzyAuthParams,
    event: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Event name (e.g., "trial.started", "purchase.completed")',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subscriber email address (provide email or externalId)',
    },
    externalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subscriber external ID (provide email or externalId)',
    },
    eventId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional unique event ID for idempotent deduplication across retries',
    },
    properties: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON object of custom event properties',
    },
    firstName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subscriber first name (used if the subscriber is auto-created)',
    },
    lastName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subscriber last name (used if the subscriber is auto-created)',
    },
    occurredAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional ISO 8601 timestamp when the event occurred',
    },
  },

  request: {
    url: `${SEQUENZY_API_BASE}/subscribers/events`,
    method: 'POST',
    headers: (params) => sequenzyHeaders(params.accessToken, true),
    body: (params) => buildSequenzyTriggerEventBody(params),
  },

  dryRunOutput: (params) => ({
    success: true,
    subscriber: {
      id: dryRunId('subscriber'),
      email: params.email?.trim() || null,
      externalId: params.externalId?.trim() || null,
      created: false,
    },
    event: {
      id: dryRunId('event'),
      name: params.event?.trim() || '',
      definitionCreated: false,
    },
    duplicate: false,
  }),

  transformResponse: async (response: Response): Promise<SequenzyTriggerEventResponse> => {
    const data = toRecord(await response.json())
    const rawSubscriber = toRecordOrNull(data.subscriber)
    const rawEvent = toRecordOrNull(data.event)

    if (data.success !== true || !rawSubscriber || !rawEvent) {
      return {
        success: false,
        output: {
          success: false,
          subscriber: mapSequenzyEventSubscriber(null),
          event: { id: '', name: '', definitionCreated: false },
          duplicate: false,
        },
        error: extractSequenzyError(data, 'Failed to trigger Sequenzy subscriber event'),
      }
    }

    return {
      success: true,
      output: {
        success: true,
        subscriber: mapSequenzyEventSubscriber(rawSubscriber),
        event: {
          id: typeof rawEvent.id === 'string' ? rawEvent.id : '',
          name: typeof rawEvent.name === 'string' ? rawEvent.name : '',
          definitionCreated: Boolean(rawEvent.definitionCreated),
        },
        duplicate: Boolean(data.duplicate),
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the event was recorded' },
    subscriber: {
      type: 'json',
      description: 'Subscriber associated with the event',
      properties: SEQUENZY_EVENT_SUBSCRIBER_PROPERTIES,
    },
    event: {
      type: 'json',
      description: 'Recorded event metadata',
      properties: {
        id: { type: 'string', description: 'Event definition ID' },
        name: { type: 'string', description: 'Event name' },
        definitionCreated: {
          type: 'boolean',
          description: 'Whether a new event definition was created',
        },
      },
    },
    duplicate: {
      type: 'boolean',
      description: 'Whether this event was deduplicated by eventId',
    },
  },
}
