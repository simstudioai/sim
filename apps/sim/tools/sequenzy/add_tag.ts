import { toRecord, toRecordOrNull } from '@sim/utils/object'
import { dryRunId } from '@/tools/dry-run'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { SequenzyAddTagResponse, SequenzyTagParams } from '@/tools/sequenzy/types'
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

/** Builds and validates the JSON body for `POST /api/v1/subscribers/tags`. */
export function buildSequenzyTagBody(params: SequenzyTagParams): Record<string, unknown> {
  const email = params.email?.trim()
  if (!email) {
    throw new Error('Subscriber email address is required')
  }
  const tag = params.tag?.trim()
  if (!tag) {
    throw new Error('Tag name is required')
  }
  return { email, tag }
}

export const sequenzyAddTagTool: ToolConfig<SequenzyTagParams, SequenzyAddTagResponse> = {
  id: 'sequenzy_add_tag',
  name: 'Sequenzy Add Tag',
  description:
    'Add a tag to a Sequenzy subscriber by email, creating the subscriber and tag definition if needed.',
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
      description: 'Tag name to add to the subscriber',
    },
  },

  request: {
    url: `${SEQUENZY_API_BASE}/subscribers/tags`,
    method: 'POST',
    headers: (params) => sequenzyHeaders(params.accessToken, true),
    body: (params) => buildSequenzyTagBody(params),
  },

  dryRunOutput: (params) => {
    const tag = params.tag?.trim() || ''
    return {
      success: true,
      subscriber: {
        id: dryRunId('subscriber'),
        email: params.email?.trim() || null,
        externalId: null,
        tags: tag ? [tag] : [],
        created: false,
      },
      tag: {
        name: tag,
        created: false,
      },
    }
  },

  transformResponse: async (response: Response): Promise<SequenzyAddTagResponse> => {
    const data = toRecord(await response.json())
    const rawSubscriber = toRecordOrNull(data.subscriber)
    const rawTag = toRecordOrNull(data.tag)

    if (data.success !== true || !rawSubscriber || !rawTag) {
      return {
        success: false,
        output: {
          success: false,
          subscriber: mapSequenzyTagSubscriber(null),
          tag: { name: '', created: false },
        },
        error: extractSequenzyError(data, 'Failed to add tag to Sequenzy subscriber'),
      }
    }

    return {
      success: true,
      output: {
        success: true,
        subscriber: mapSequenzyTagSubscriber(rawSubscriber),
        tag: {
          name: typeof rawTag.name === 'string' ? rawTag.name : '',
          created: Boolean(rawTag.created),
        },
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the tag was added' },
    subscriber: {
      type: 'json',
      description: 'Updated subscriber with current tags',
      properties: SEQUENZY_TAG_SUBSCRIBER_PROPERTIES,
    },
    tag: {
      type: 'json',
      description: 'Tag result',
      properties: {
        name: { type: 'string', description: 'Tag name' },
        created: { type: 'boolean', description: 'Whether a new tag definition was created' },
      },
    },
  },
}
