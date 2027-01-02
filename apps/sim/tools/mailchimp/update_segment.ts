import type { MailchimpSegment } from '@/tools/mailchimp/types'
import {
  buildMailchimpUrl,
  buildSegmentBody,
  MAILCHIMP_ERROR_EXTRACTOR,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpUpdateSegmentParams {
  apiKey: string
  listId: string
  segmentId: string
  segmentName?: string
  segmentOptions?: string
  staticSegment?: string
}

export interface MailchimpUpdateSegmentResponse {
  success: boolean
  output: {
    segment: MailchimpSegment
    segment_id: string
    success: boolean
  }
}

export const mailchimpUpdateSegmentTool: ToolConfig<
  MailchimpUpdateSegmentParams,
  MailchimpUpdateSegmentResponse
> = {
  id: 'mailchimp_update_segment',
  name: 'Update Segment in Mailchimp Audience',
  description: 'Update an existing segment in a Mailchimp audience',
  version: '1.0.0',
  effect: 'write',
  oauth: MAILCHIMP_CREDENTIAL_OAUTH,
  errorExtractor: MAILCHIMP_ERROR_EXTRACTOR,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailchimp API key with server prefix',
    },
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the audience/list (e.g., "abc123def4")',
    },
    segmentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the segment (e.g., "12345")',
    },
    segmentName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The name of the segment (e.g., "VIP Customers")',
    },
    segmentOptions: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON object of segment options (e.g., {"match": "all", "conditions": [...]})',
    },
    staticSegment: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Emails for a static segment, comma-separated or a JSON array (e.g., "a@example.com, b@example.com"). Cannot be combined with segment options',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/lists/${safeUrlPathSegment(params.listId, 'listId')}/segments/${safeUrlPathSegment(params.segmentId, 'segmentId')}`
      ),
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => buildSegmentBody(params),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        segment: data,
        segment_id: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Updated segment data',
      properties: {
        segment: { type: 'object', description: 'Updated segment object' },
        segment_id: { type: 'string', description: 'Segment ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
