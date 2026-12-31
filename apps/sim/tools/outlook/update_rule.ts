import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  CleanedOutlookRule,
  OutlookResultsResponse,
  OutlookRuleWriteParams,
} from '@/tools/outlook/types'
import { OUTLOOK_RULE_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import {
  buildOutlookRuleBody,
  cleanOutlookRule,
  OUTLOOK_RULE_WRITE_PARAMS,
  outlookGraphHeaders,
} from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const outlookUpdateRuleTool: ToolConfig<
  OutlookRuleWriteParams,
  OutlookResultsResponse<CleanedOutlookRule>
> = {
  id: 'outlook_update_rule',
  name: 'Outlook Update Inbox Rule',
  description: 'Change an inbox rule; only the fields you provide are updated',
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
      description: 'ID of the rule to update (from List Inbox Rules)',
    },
    ...OUTLOOK_RULE_WRITE_PARAMS,
  },

  request: {
    url: (params) =>
      microsoftGraphUrl(
        `/v1.0/me/mailFolders/inbox/messageRules/${safeUrlPathSegment(params.ruleId?.trim() ?? '', 'ruleId', { allowSeparators: true })}`
      ),
    method: 'PATCH',
    headers: (params) => outlookGraphHeaders(params.accessToken, true),
    body: (params) => {
      const body = buildOutlookRuleBody(params)
      if (Object.keys(body).length === 0) throw new Error('Provide at least one field to update')
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const rule = cleanOutlookRule(await response.json())
    return {
      success: true,
      output: { message: `Updated inbox rule "${rule.displayName ?? rule.id}".`, results: rule },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'The updated inbox rule',
      properties: OUTLOOK_RULE_OUTPUT_PROPERTIES,
    },
  },
}
