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
    'List the questions the person running the workflow asked Sim between startDate (inclusive) and endDate (exclusive, at most 92 days later), oldest first: the Assistant, agent chats, the Slack app and Search MCP chat. Each carries its time, a link to the conversation and, with includeAnswers, the start of the answer. Only the person’s own conversations that still exist are listed. Follow nextCursor for the next page.',
  version: '1.0.0',
  effect: 'read',

  params: {
    startDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Inclusive lower bound on when the question was asked, as an ISO datetime with a timezone offset.',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Exclusive upper bound, at most 92 days after startDate; defaults to now.',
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
      description: 'nextCursor from the previous page of the same window.',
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
        includeAnswers: params.includeAnswers,
      }),
  },

  transformResponse: organizationToolOutput,

  outputs: {
    questions: {
      type: 'array',
      description:
        'The questions, oldest first: timestamp, question, chatId, conversationUrl, surface, answerExcerpt',
    },
    nextCursor: { type: 'string', description: 'Cursor for the next page of the same window' },
  },
}
