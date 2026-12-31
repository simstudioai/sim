import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  CleanedOutlookAutoReplies,
  OutlookAccessTokenParams,
  OutlookResultsResponse,
} from '@/tools/outlook/types'
import { OUTLOOK_AUTO_REPLIES_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import { cleanOutlookAutoReplies, outlookGraphHeaders } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'

export const outlookGetAutoRepliesTool: ToolConfig<
  OutlookAccessTokenParams,
  OutlookResultsResponse<CleanedOutlookAutoReplies>
> = {
  id: 'outlook_get_auto_replies',
  name: 'Outlook Get Automatic Replies',
  description: 'Get the automatic reply (out-of-office) settings of the Outlook mailbox',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.MICROSOFT_GRAPH_ERRORS,

  oauth: {
    required: true,
    provider: 'outlook',
    requiredScopes: ['MailboxSettings.Read'],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
  },

  request: {
    url: () => microsoftGraphUrl('/v1.0/me/mailboxSettings/automaticRepliesSetting'),
    method: 'GET',
    headers: (params) => outlookGraphHeaders(params.accessToken),
  },

  transformResponse: async (response: Response) => {
    const results = cleanOutlookAutoReplies(await response.json())
    return {
      success: true,
      output: {
        message: `Automatic replies are ${results.status ?? 'unknown'}.`,
        results,
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'Automatic reply settings',
      properties: OUTLOOK_AUTO_REPLIES_OUTPUT_PROPERTIES,
    },
  },
}
