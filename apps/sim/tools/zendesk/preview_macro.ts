import { toRecord, toRecordOrNull } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  buildZendeskUrl,
  readZendeskJson,
  ZENDESK_ACCOUNT_PARAMS,
  type ZendeskAccountParams,
  zendeskJsonHeaders,
} from '@/tools/zendesk/types'

interface ZendeskPreviewMacroParams extends ZendeskAccountParams {
  ticketId: string
  macroId: string
}

interface ZendeskPreviewMacroResponse {
  success: boolean
  output: { macro_preview: Record<string, unknown> | null; success: boolean }
}

/** @see https://developer.zendesk.com/api-reference/ticketing/business-rules/macros/#show-ticket-after-changes */
export const zendeskPreviewMacroTool: ToolConfig<
  ZendeskPreviewMacroParams,
  ZendeskPreviewMacroResponse
> = {
  id: 'zendesk_preview_macro',
  name: 'Preview Macro in Zendesk',
  description: 'Show a ticket as it would be after applying a macro, without changing the ticket',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    ticketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket ID as a numeric string (e.g., "12345")',
    },
    macroId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Macro ID as a numeric string (e.g., "25")',
    },
  },

  request: {
    url: (params) =>
      buildZendeskUrl(
        params.subdomain,
        `/tickets/${safeUrlPathSegment(params.ticketId, 'ticketId')}/macros/${safeUrlPathSegment(params.macroId, 'macroId')}/apply`
      ),
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'preview_macro')
    const result = toRecord(data.result)
    return {
      success: true,
      output: { macro_preview: toRecordOrNull(result.ticket), success: true },
    }
  },

  outputs: {
    macro_preview: {
      type: 'object',
      description: 'The full ticket as it would be after the macro',
      optional: true,
      properties: {
        id: { type: 'number', description: 'Ticket ID', optional: true },
        url: { type: 'string', description: 'API URL of the ticket', optional: true },
        assignee_id: { type: 'number', description: 'Assignee user ID', optional: true },
        group_id: { type: 'number', description: 'Group ID', optional: true },
        comment: {
          type: 'object',
          description: 'Comment the macro would add',
          optional: true,
          properties: {
            body: { type: 'string', description: 'Comment text', optional: true },
            public: {
              type: 'boolean',
              description: 'Whether the comment would be a public reply',
              optional: true,
            },
            scoped_body: {
              type: 'json',
              description: 'Comment text per channel, as [channel, text] pairs',
              optional: true,
            },
          },
        },
        fields: {
          type: 'array',
          description: 'Custom field values',
          optional: true,
          items: {
            type: 'object',
            properties: {
              id: { type: 'number', description: 'Custom field ID' },
              value: { type: 'json', description: 'Custom field value', optional: true },
            },
          },
        },
      },
    },
  },
}
