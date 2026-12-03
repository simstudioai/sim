import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import type { ChatCompletionPayload } from '@/providers/openai-compat/chat-completions'
import type { ProviderRequest } from '@/providers/types'
import { generateSchemaInstructions } from '@/providers/utils'

/**
 * Structured output for a Chat Completions host without a usable `response_format`: the
 * schema travels as a trailing user message, and the payload gets no `response_format`.
 */
export async function applyPromptSchema(
  _payload: ChatCompletionPayload,
  messages: ChatCompletionMessageParam[],
  responseFormat: NonNullable<ProviderRequest['responseFormat']>
): Promise<ChatCompletionMessageParam[]> {
  return [
    ...messages,
    {
      role: 'user',
      content: generateSchemaInstructions(responseFormat.schema, responseFormat.name),
    },
  ]
}
