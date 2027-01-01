import { toBooleanFromInput } from '@sim/utils/coerce'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpScheduleCampaignParams {
  apiKey: string
  campaignId: string
  scheduleTime: string
  timewarp?: boolean | string
  batchCount?: number | string
  batchDelay?: number | string
}

export interface MailchimpScheduleCampaignResponse {
  success: boolean
}

export const mailchimpScheduleCampaignTool: ToolConfig<
  MailchimpScheduleCampaignParams,
  MailchimpScheduleCampaignResponse
> = {
  id: 'mailchimp_schedule_campaign',
  name: 'Schedule Campaign in Mailchimp',
  description: 'Schedule a Mailchimp campaign to be sent at a specific time',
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
    campaignId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the campaign to schedule (e.g., "abc123def4")',
    },
    scheduleTime: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'UTC send time in ISO 8601 format, on the quarter-hour (e.g., "2024-12-25T10:00:00Z")',
    },
    timewarp: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Send at the schedule time in each recipient's own time zone. Cannot be combined with batch delivery",
    },
    batchCount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of batches to split the send into (set together with batch delay)',
    },
    batchDelay: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Minutes to wait between batches (set together with batch count)',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}/actions/schedule`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = { schedule_time: params.scheduleTime }
      const timewarp = toBooleanFromInput(params.timewarp)
      if (timewarp !== undefined) body.timewarp = timewarp
      const batchCount = parseIntegerParam(params.batchCount, 'Batch count')
      const batchDelay = parseIntegerParam(params.batchDelay, 'Batch delay')
      if (batchCount !== undefined || batchDelay !== undefined) {
        if (timewarp === true) {
          throw new Error('Timewarp cannot be combined with batch delivery')
        }
        if (batchCount === undefined || batchDelay === undefined) {
          throw new Error('Batch delivery needs both a batch count and a batch delay')
        }
        body.batch_delivery = { batch_count: batchCount, batch_delay: batchDelay }
      }
      return body
    },
  },

  transformResponse: async () => {
    return {
      success: true,
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the campaign was successfully scheduled' },
  },
}
