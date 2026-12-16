import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { OutlookDeleteRuleParams, OutlookResultsResponse } from '@/tools/outlook/types'
import { outlookGraphHeaders } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const outlookDeleteRuleTool: ToolConfig<
  OutlookDeleteRuleParams,
  OutlookResultsResponse<{ ruleId: string; deleted: boolean }>
> = {
  id: 'outlook_delete_rule',
  name: 'Outlook Delete Inbox Rule',
  description: 'Delete an inbox rule',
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
    ruleId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the rule to delete (from List Inbox Rules)',
    },
  },

  request: {
    url: (params) =>
      microsoftGraphUrl(
        `/v1.0/me/mailFolders/inbox/messageRules/${safeUrlPathSegment(params.ruleId?.trim() ?? '', 'ruleId', { allowSeparators: true })}`
      ),
    method: 'DELETE',
    headers: (params) => outlookGraphHeaders(params.accessToken),
  },

  transformResponse: async (response: Response, params?: OutlookDeleteRuleParams) => {
    await response.body?.cancel()
    const ruleId = params?.ruleId?.trim() ?? ''
    return {
      success: true,
      output: { message: 'Inbox rule deleted.', results: { ruleId, deleted: true } },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'Deletion result',
      properties: {
        ruleId: { type: 'string', description: 'ID of the deleted rule' },
        deleted: { type: 'boolean', description: 'Whether the rule was deleted' },
      },
    },
  },
}
