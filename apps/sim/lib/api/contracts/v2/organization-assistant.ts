import { z } from 'zod'
import { chatSearchMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { noInputSchema, organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2DataResponse } from '@/lib/api/contracts/v2/shared'

const { query, chatId } = chatSearchMcpSchema.shape

const assistantAnswerSchema = z.object({
  content: z
    .string()
    .describe('The answer in Markdown. Each source it cites is a numbered link, such as `[1](…)`.'),
  citations: z
    .array(
      z.object({
        id: z.string().describe('Identifies the source within this answer.'),
        title: z.string().describe('Title of the document or web page.'),
        url: z.string().describe('Link to the source.'),
        documentId: z
          .string()
          .optional()
          .describe('The document as search names it. Absent for a web page.'),
      })
    )
    .describe('Sources cited, in the order of their numbers.'),
  chatId: z
    .string()
    .optional()
    .describe('Send it back to ask a follow-up. Absent only when the answer could not be stored.'),
  conversationUrl: z
    .string()
    .optional()
    .describe('Link to the conversation in Sim. Present when it is in the caller’s chat list.'),
})

export const v2AskOrganizationAssistantContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/assistant',
  params: z.strictObject({
    organizationId: organizationIdSchema.describe('Organization whose Assistant to ask.'),
  }),
  query: noInputSchema,
  /** The Search MCP `chat` tool's input, with how to answer and whether to list the chat. */
  body: chatSearchMcpSchema.extend({
    query: query.describe('The question.'),
    chatId: chatId.describe(
      'The `chatId` of an earlier answer, to ask a follow-up in that conversation. Omitted, a new one starts.'
    ),
    stream: z
      .boolean()
      .default(false)
      .describe(
        'Stream the answer as it is written, as one JSON object per line (`application/x-ndjson`), instead of returning it whole.'
      ),
    saveChat: z
      .boolean()
      .default(false)
      .describe(
        'Show the conversation in the caller’s Assistant chat list. Off, it is stored only so its `chatId` can continue it. On a follow-up, true adds it to the list, and false never removes it.'
      ),
  }),
  /** The JSON answer. With `stream` the same object is the `data` of the closing `final` event. */
  response: { mode: 'json', schema: v2DataResponse(assistantAnswerSchema) },
})
