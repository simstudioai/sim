import { toRecord } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { buildGraphEventDateTime } from '@/tools/outlook/calendar-utils'
import type {
  CleanedOutlookAutoReplies,
  OutlookResultsResponse,
  OutlookSetAutoRepliesParams,
} from '@/tools/outlook/types'
import {
  OUTLOOK_AUTO_REPLIES_OUTPUT_PROPERTIES,
  OUTLOOK_AUTO_REPLY_AUDIENCES,
  OUTLOOK_AUTO_REPLY_STATUSES,
} from '@/tools/outlook/types'
import { cleanOutlookAutoReplies, outlookGraphHeaders } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'

function pickOption<T extends string>(
  value: unknown,
  options: readonly T[],
  label: string
): T | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const normalized = String(value).trim().toLowerCase()
  const match = options.find((option) => option.toLowerCase() === normalized)
  if (!match) throw new Error(`${label} must be one of: ${options.join(', ')}`)
  return match
}

export const outlookSetAutoRepliesTool: ToolConfig<
  OutlookSetAutoRepliesParams,
  OutlookResultsResponse<CleanedOutlookAutoReplies>
> = {
  id: 'outlook_set_auto_replies',
  name: 'Outlook Set Automatic Replies',
  description:
    'Turn automatic replies (out-of-office) on, off, or on a schedule, and set the reply messages',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.MICROSOFT_GRAPH_ERRORS,

  oauth: {
    required: true,
    provider: 'outlook',
    requiredScopes: ['MailboxSettings.ReadWrite'],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
    status: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'disabled, alwaysEnabled, or scheduled (scheduled needs both start and end)',
    },
    externalAudience: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'External senders who get the reply: none, contactsOnly, or all',
    },
    internalReplyMessage: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reply sent to people inside the organization (HTML allowed)',
    },
    externalReplyMessage: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reply sent to people outside the organization (HTML allowed)',
    },
    scheduledStartDateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Start of the scheduled window, e.g. 2026-12-24T09:00:00 (must be in the future)',
    },
    scheduledEndDateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'End of the scheduled window, e.g. 2027-01-02T09:00:00',
    },
    timeZone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Time zone of the scheduled window (default: UTC), e.g. Pacific Standard Time',
    },
  },

  request: {
    url: () => microsoftGraphUrl('/v1.0/me/mailboxSettings'),
    method: 'PATCH',
    headers: (params) => outlookGraphHeaders(params.accessToken, true),
    body: (params) => {
      const status = pickOption(params.status, OUTLOOK_AUTO_REPLY_STATUSES, 'status')
      if (!status) throw new Error('status is required')
      const start = params.scheduledStartDateTime?.trim()
      const end = params.scheduledEndDateTime?.trim()
      if (status === 'scheduled' && (!start || !end)) {
        throw new Error('A scheduled automatic reply needs both a start and an end date and time')
      }
      const timeZone = params.timeZone?.trim() || undefined
      const setting: Record<string, unknown> = { status }
      const externalAudience = pickOption(
        params.externalAudience,
        OUTLOOK_AUTO_REPLY_AUDIENCES,
        'externalAudience'
      )
      if (externalAudience) setting.externalAudience = externalAudience
      if (params.internalReplyMessage !== undefined && params.internalReplyMessage !== '') {
        setting.internalReplyMessage = params.internalReplyMessage
      }
      if (params.externalReplyMessage !== undefined && params.externalReplyMessage !== '') {
        setting.externalReplyMessage = params.externalReplyMessage
      }
      if (status === 'scheduled' && start && end) {
        setting.scheduledStartDateTime = buildGraphEventDateTime(start, timeZone)
        setting.scheduledEndDateTime = buildGraphEventDateTime(end, timeZone)
      }
      return { automaticRepliesSetting: setting }
    },
  },

  transformResponse: async (response: Response) => {
    const data = toRecord(await response.json())
    const results = cleanOutlookAutoReplies(data.automaticRepliesSetting)
    return {
      success: true,
      output: {
        message: `Automatic replies set to ${results.status ?? 'the requested state'}.`,
        results,
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'Automatic reply settings after the update',
      properties: OUTLOOK_AUTO_REPLIES_OUTPUT_PROPERTIES,
    },
  },
}
