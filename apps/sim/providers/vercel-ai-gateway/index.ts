import { createLogger } from '@sim/logger'
import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type { StreamingExecution } from '@/executor/types'
import { getProviderDefaultModel, getProviderModels } from '@/providers/models'
import {
  type ChatCompletionPayload,
  executeChatCompletionRequest,
} from '@/providers/openai-compat/chat-completions'
import { applyPromptSchema } from '@/providers/openai-compat/prompt-schema'
import { buildJsonSchemaResponseFormat } from '@/providers/response-format'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'

const logger = createLogger('VercelAIGatewayProvider')

/** Vercel AI Gateway OpenAI-compatible endpoint. BYOK only: Sim never hosts a key or bills usage. */
const VERCEL_AI_GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh/v1'

/**
 * Sends the schema natively and in the prompt: some upstreams the gateway lists as supporting
 * structured outputs ignore the native format.
 */
async function applyResponseFormat(
  targetPayload: ChatCompletionPayload,
  messages: ChatCompletionMessageParam[],
  responseFormat: NonNullable<ProviderRequest['responseFormat']>
): Promise<ChatCompletionMessageParam[]> {
  targetPayload.response_format = buildJsonSchemaResponseFormat(responseFormat, {
    includeStrict: false,
  })
  return applyPromptSchema(targetPayload, messages, responseFormat)
}

export const vercelAIGatewayProvider: ProviderConfig = {
  id: 'vercel-ai-gateway',
  name: 'Vercel AI Gateway',
  description: 'Models from many providers through Vercel AI Gateway (bring your own key)',
  version: '1.0.0',
  models: getProviderModels('vercel-ai-gateway'),
  defaultModel: getProviderDefaultModel('vercel-ai-gateway'),

  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    if (!request.apiKey) {
      throw new Error('API key is required for Vercel AI Gateway')
    }

    const client = new OpenAI({
      ...openAICompatTransport(),
      fetch: outboundFetch,
      apiKey: request.apiKey,
      baseURL: VERCEL_AI_GATEWAY_BASE_URL,
    })

    const requestedModel = request.model.replace(/^vercel-ai-gateway\//i, '')

    logger.info('Preparing Vercel AI Gateway request', {
      model: requestedModel,
      hasSystemPrompt: !!request.systemPrompt,
      hasMessages: !!request.messages?.length,
      hasTools: !!request.tools?.length,
      toolCount: request.tools?.length || 0,
      hasResponseFormat: !!request.responseFormat,
      stream: !!request.stream,
    })

    return executeChatCompletionRequest(request, {
      providerId: 'vercel-ai-gateway',
      providerName: 'Vercel AI Gateway',
      client,
      requestedModel,
      reportedModel: request.model,
      logger,
      applyResponseFormat,
      reasoningFields: ['reasoning', 'reasoning_content'],
      preserveReasoningDetails: true,
      recordPendingUsage: true,
    })
  },
}
