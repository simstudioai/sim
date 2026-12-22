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

export const outlookCreateRuleTool: ToolConfig<
  OutlookRuleWriteParams,
  OutlookResultsResponse<CleanedOutlookRule>
> = {
  id: 'outlook_create_rule',
  name: 'Outlook Create Inbox Rule',
  description:
    'Create an inbox rule that runs actions (move, forward, categorize, ...) on incoming messages matching its conditions',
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
    ...OUTLOOK_RULE_WRITE_PARAMS,
    displayName: { ...OUTLOOK_RULE_WRITE_PARAMS.displayName, required: true },
    sequence: { ...OUTLOOK_RULE_WRITE_PARAMS.sequence, required: true },
    actions: { ...OUTLOOK_RULE_WRITE_PARAMS.actions, required: true },
  },

  request: {
    url: () => microsoftGraphUrl('/v1.0/me/mailFolders/inbox/messageRules'),
    method: 'POST',
    headers: (params) => outlookGraphHeaders(params.accessToken, true),
    body: (params) => {
      const body: Record<string, unknown> = { isEnabled: true, ...buildOutlookRuleBody(params) }
      if (!body.displayName) throw new Error('displayName is required')
      if (body.sequence === undefined) throw new Error('sequence is required')
      if (!body.actions) throw new Error('actions is required')
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const rule = cleanOutlookRule(await response.json())
    return {
      success: true,
      output: { message: `Created inbox rule "${rule.displayName ?? rule.id}".`, results: rule },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'The created inbox rule',
      properties: OUTLOOK_RULE_OUTPUT_PROPERTIES,
    },
  },
}
