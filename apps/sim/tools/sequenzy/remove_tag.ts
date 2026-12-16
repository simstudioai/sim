import { toRecord, toRecordOrNull } from '@sim/utils/object'
import { dryRunId } from '@/tools/dry-run'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { buildSequenzyTagBody } from '@/tools/sequenzy/add_tag'
import type { SequenzyRemoveTagResponse, SequenzyTagParams } from '@/tools/sequenzy/types'
import { SEQUENZY_TAG_SUBSCRIBER_PROPERTIES } from '@/tools/sequenzy/types'
import {
  extractSequenzyError,
  mapSequenzyTagSubscriber,
  SEQUENZY_API_BASE,
  sequenzyAuthParams,
  sequenzyHeaders,
  sequenzyOAuth,
} from '@/tools/sequenzy/utils'
import type { ToolConfig } from '@/tools/types'

export const sequenzyRemoveTagTool: ToolConfig<SequenzyTagParams, SequenzyRemoveTagResponse> = {
  id: 'sequenzy_remove_tag',
  name: 'Sequenzy Remove Tag',
  description:
    'Remove a tag from a Sequenzy subscriber by email without creating a new subscriber.',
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
    tag: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Tag name to remove from the subscriber',
    },
  },

  request: {
    url: `${SEQUENZY_API_BASE}/subscribers/tags/remove`,
    method: 'POST',
    headers: (params) => sequenzyHeaders(params.accessToken, true),
    body: (params) => buildSequenzyTagBody(params),
  },

  dryRunOutput: (params) => ({
    success: true,
    subscriber: {
      id: dryRunId('subscriber'),
      email: params.email?.trim() || null,
      externalId: null,
      tags: [],
      created: false,
    },
    tag: {
      name: params.tag?.trim() || '',
      removed: true,
    },
    subscriberFound: true,
  }),

  transformResponse: async (response: Response): Promise<SequenzyRemoveTagResponse> => {
    const data = toRecord(await response.json())
    const rawSubscriber = toRecordOrNull(data.subscriber)
    const rawTag = toRecordOrNull(data.tag)

    if (data.success !== true || !rawSubscriber || !rawTag) {
      return {
        success: false,
        output: {
          success: false,
          subscriber: mapSequenzyTagSubscriber(null),
          tag: { name: '', removed: false },
          subscriberFound: false,
        },
        error: extractSequenzyError(data, 'Failed to remove tag from Sequenzy subscriber'),
      }
    }

    return {
      success: true,
      output: {
        success: true,
        subscriber: mapSequenzyTagSubscriber(rawSubscriber),
        tag: {
          name: typeof rawTag.name === 'string' ? rawTag.name : '',
          removed: Boolean(rawTag.removed),
        },
        subscriberFound: typeof data.subscriberFound === 'boolean' ? data.subscriberFound : true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the tag removal request succeeded' },
    subscriber: {
      type: 'json',
      description: 'Subscriber record with remaining tags',
      properties: SEQUENZY_TAG_SUBSCRIBER_PROPERTIES,
    },
    tag: {
      type: 'json',
      description: 'Tag removal result',
      properties: {
        name: { type: 'string', description: 'Tag name' },
        removed: { type: 'boolean', description: 'Whether the tag was present and removed' },
      },
    },
    subscriberFound: {
      type: 'boolean',
      description: 'Whether a matching subscriber existed in Sequenzy',
    },
  },
}
