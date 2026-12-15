import { toArray, toRecord } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  CleanedOutlookRule,
  OutlookAccessTokenParams,
  OutlookResultsResponse,
} from '@/tools/outlook/types'
import { OUTLOOK_RULE_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import { cleanOutlookRule, outlookGraphHeaders } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'

export const outlookListRulesTool: ToolConfig<
  OutlookAccessTokenParams,
  OutlookResultsResponse<CleanedOutlookRule[]>
> = {
  id: 'outlook_list_rules',
  name: 'Outlook List Inbox Rules',
  description: 'List the inbox rules of the Outlook mailbox, in the order they run',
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
    url: () => microsoftGraphUrl('/v1.0/me/mailFolders/inbox/messageRules'),
    method: 'GET',
    headers: (params) => outlookGraphHeaders(params.accessToken),
  },

  transformResponse: async (response: Response) => {
    const data = toRecord(await response.json())
    const rules = toArray(data.value).map(cleanOutlookRule)
    return {
      success: true,
      output: {
        message: `Found ${rules.length} inbox rule(s).`,
        results: rules,
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'array',
      description: 'Inbox rules',
      items: { type: 'object', properties: OUTLOOK_RULE_OUTPUT_PROPERTIES },
    },
  },
}
