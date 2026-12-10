import { createLogger } from '@sim/logger'
import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type { StreamingExecution } from '@/executor/types'
import {
  getProviderDefaultModel,
  getProviderModels,
  supportsForcedToolUse,
} from '@/providers/models'
import {
  type ChatCompletionPayload,
  executeChatCompletionRequest,
} from '@/providers/openai-compat/chat-completions'
import { buildJsonSchemaResponseFormat } from '@/providers/response-format'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'

const logger = createLogger('BF16Provider')

const BF16_BASE_URL = 'https://api.bf16.ai/v1'

/**
 * Strips the leading `bf16/` provider namespace before sending the model ID upstream,
 * while preserving the `bf16/auto` smart-router ID intact.
 */
export function resolveBF16Model(model: string): string {
  if (/^bf16\/auto(?::[\w-]+)?$/i.test(model)) {
    return model.toLowerCase()
  }
  return model.replace(/^bf16\//i, '')
}

async function applyResponseFormat(
  payload: ChatCompletionPayload,
  messages: ChatCompletionMessageParam[],
  responseFormat: NonNullable<ProviderRequest['responseFormat']>
): Promise<ChatCompletionMessageParam[]> {
  payload.response_format = buildJsonSchemaResponseFormat(responseFormat)
  return messages
}

export const bf16Provider: ProviderConfig = {
  id: 'bf16',
  name: 'BF16',
  description: '1M-context open-weight coding models via an OpenAI-compatible API',
  version: '1.0.0',
  models: getProviderModels('bf16'),
  defaultModel: getProviderDefaultModel('bf16'),
  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    if (!request.apiKey) throw new Error('API key is required for BF16')
    const client = new OpenAI({
      ...openAICompatTransport(),
      fetch: outboundFetch,
      apiKey: request.apiKey,
      baseURL: BF16_BASE_URL,
    })
    const tools = supportsForcedToolUse(request.model)
      ? request.tools
      : request.tools?.map((tool) =>
          tool.usageControl === 'force' ? { ...tool, usageControl: 'auto' as const } : tool
        )
    return executeChatCompletionRequest(
      { ...request, tools },
      {
        providerId: 'bf16',
        providerName: 'BF16',
        client,
        requestedModel: resolveBF16Model(request.model),
        reportedModel: request.model,
        logger,
        applyResponseFormat,
        reasoningFields: ['reasoning_content'],
        recordPendingUsage: true,
      }
    )
  },
}
