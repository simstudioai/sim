import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { dryRunId } from '@/tools/dry-run'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  SequenzyCreateSubscriberParams,
  SequenzyCreateSubscriberResponse,
} from '@/tools/sequenzy/types'
import { SEQUENZY_SUBSCRIBER_RECORD_PROPERTIES } from '@/tools/sequenzy/types'
import {
  extractSequenzyError,
  mapSequenzySubscriberRecord,
  parseSequenzyJsonObject,
  parseSequenzyStringList,
  SEQUENZY_API_BASE,
  sequenzyAuthParams,
  sequenzyHeaders,
  sequenzyOAuth,
} from '@/tools/sequenzy/utils'
import type { ToolConfig } from '@/tools/types'

/** Builds and validates the JSON body for `POST /api/v1/subscribers`. */
function buildSequenzyCreateSubscriberBody(
  params: SequenzyCreateSubscriberParams
): Record<string, unknown> {
  const email = params.email?.trim()
  if (!email) {
    throw new Error('Subscriber email address is required')
  }

  const payload: Record<string, unknown> = { email }

  const externalId = params.externalId?.trim()
  if (externalId) payload.externalId = externalId

  const firstName = params.firstName?.trim()
  if (firstName) payload.firstName = firstName

  const lastName = params.lastName?.trim()
  if (lastName) payload.lastName = lastName

  const tags = parseSequenzyStringList(params.tags, 'tags')
  if (tags) payload.tags = tags

  const lists = parseSequenzyStringList(params.lists, 'lists')
  if (lists) payload.lists = lists

  const customAttributes = parseSequenzyJsonObject(params.customAttributes, 'customAttributes')
  if (customAttributes) payload.customAttributes = customAttributes

  if (params.duplicateStrategy) {
    payload.duplicateStrategy = params.duplicateStrategy
  }

  if (typeof params.enrollInSequences === 'boolean') {
    payload.enrollInSequences = params.enrollInSequences
  }

  return payload
}

export const sequenzyCreateSubscriberTool: ToolConfig<
  SequenzyCreateSubscriberParams,
  SequenzyCreateSubscriberResponse
> = {
  id: 'sequenzy_create_subscriber',
  name: 'Sequenzy Create Subscriber',
  description:
    'Create or update a subscriber in Sequenzy with profile fields, tags, list memberships, and custom attributes.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,
  oauth: sequenzyOAuth,

  params: {
    ...sequenzyAuthParams,
    email: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Subscriber email address',
    },
    externalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'External user ID from your application',
    },
    firstName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subscriber first name',
    },
    lastName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subscriber last name',
    },
    tags: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tags to apply (JSON array of strings or comma-separated tag names)',
    },
    lists: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'List IDs to add the subscriber to (JSON array or comma-separated IDs)',
    },
    customAttributes: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON object of custom subscriber attributes',
    },
    duplicateStrategy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'How to handle an existing subscriber: "skip" (default), "merge", or "overwrite"',
    },
    enrollInSequences: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to enroll the subscriber in matching sequences (defaults to true)',
    },
  },

  request: {
    url: `${SEQUENZY_API_BASE}/subscribers`,
    method: 'POST',
    headers: (params) => sequenzyHeaders(params.accessToken, true),
    body: (params) => buildSequenzyCreateSubscriberBody(params),
  },

  dryRunOutput: (params) => ({
    success: true,
    subscriber: {
      id: dryRunId('subscriber'),
      email: params.email?.trim() || null,
      externalId: params.externalId?.trim() || null,
      firstName: params.firstName?.trim() || null,
      lastName: params.lastName?.trim() || null,
      status: 'active',
      tags: parseSequenzyStringList(params.tags, 'tags') ?? [],
      customAttributes:
        parseSequenzyJsonObject(params.customAttributes, 'customAttributes') ?? null,
      createdAt: null,
      updatedAt: null,
      unsubscribedAt: null,
      created: true,
      updated: false,
      skipped: false,
    },
    sequencesStarted: [],
  }),

  transformResponse: async (response: Response): Promise<SequenzyCreateSubscriberResponse> => {
    const data = toRecord(await response.json())
    const rawSubscriber = toRecordOrNull(data.subscriber)

    if (data.success !== true || !rawSubscriber) {
      return {
        success: false,
        output: {
          success: false,
          subscriber: mapSequenzySubscriberRecord(null),
          sequencesStarted: [],
        },
        error: extractSequenzyError(data, 'Failed to create Sequenzy subscriber'),
      }
    }

    const sequencesStarted = toArray(data.sequencesStarted)
      .map((item) => toRecordOrNull(item))
      .filter(
        (item): item is Record<string, unknown> => item !== null && typeof item.id === 'string'
      )
      .map((item) => ({
        id: item.id as string,
        name: typeof item.name === 'string' ? item.name : '',
      }))

    return {
      success: true,
      output: {
        success: true,
        subscriber: mapSequenzySubscriberRecord(rawSubscriber),
        sequencesStarted,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the subscriber request succeeded' },
    subscriber: {
      type: 'json',
      description: 'Created or matched subscriber record',
      properties: SEQUENZY_SUBSCRIBER_RECORD_PROPERTIES,
    },
    sequencesStarted: {
      type: 'array',
      description: 'Automation sequences started for this subscriber',
      items: {
        type: 'object',
        description: 'Started sequence',
        properties: {
          id: { type: 'string', description: 'Sequence ID' },
          name: { type: 'string', description: 'Sequence name' },
        },
      },
    },
  },
}
