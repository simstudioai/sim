import type {
  OrganizationListMyChatHistoryParams,
  OrganizationToolResponse,
} from '@/tools/organization/types'
import { organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

/** The run's person's own questions to Sim, as the Search MCP `list_my_chat_history` tool lists them. */
export const organizationListMyChatHistoryTool: InternalToolConfig<
  OrganizationListMyChatHistoryParams,
  OrganizationToolResponse
> = {
  id: 'organization_list_my_chat_history',
  name: 'Organization List My Chat History',
  description:
    'List the questions the person running the workflow asked Sim between startDate (inclusive, 7 days before endDate by default) and endDate (exclusive, now by default; at most 92 days apart), newest first unless sortBy is oldest: the Assistant, agent chats, the Slack app and Search MCP chat. Each carries its time, a link to the conversation and, with includeAnswers, the start of the answer. Only the person’s own conversations that still exist are listed. Follow nextCursor for the next page. Results are returned to the workflow and appear in its run logs, which other workspace members can read.',
  version: '1.0.0',
  effect: 'read',

  params: {
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Inclusive start of the window, an ISO datetime with a timezone offset. Defaults to 7 days before endDate; the window spans at most 92 days.',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Exclusive end of the window, an ISO datetime; defaults to now.',
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'newest (the default) or oldest first.',
    },
    topK: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Questions per page, 50 by default and at most 100.',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextCursor from the previous page of the same window and order.',
    },
    includeAnswers: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Adds the start of Sim's answer to each question.",
    },
  },

  operation: {
    secretProvenance: { response: { incomplete: 'reject' } },
    input: (params) =>
      presentFields({
        startDate: params.startDate,
        endDate: params.endDate,
        topK: params.topK,
        cursor: params.cursor,
        sortBy: params.sortBy,
        includeAnswers: params.includeAnswers,
      }),
  },

  transformResponse: organizationToolOutput,

  outputs: {
    window: { type: 'json', description: 'The window read: startDate and endDate' },
    questions: {
      type: 'array',
      description:
        'The questions, newest first by default: timestamp, question, chatId, conversationUrl, surface, answerExcerpt',
    },
    total: {
      type: 'number',
      description: 'Questions in the window, on the first page only',
      optional: true,
    },
    nextCursor: { type: 'string', description: 'Cursor for the next page of the same window' },
  },
}
