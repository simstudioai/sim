import { createLogger } from '@sim/logger'
import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { resolveScalewayBaseUrl } from '@/lib/api-key/scaleway-project'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type { StreamingExecution } from '@/executor/types'
import { getProviderDefaultModel, getProviderModels } from '@/providers/models'
import {
  type ChatCompletionPayload,
  executeChatCompletionRequest,
} from '@/providers/openai-compat/chat-completions'
import { buildJsonSchemaResponseFormat } from '@/providers/response-format'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'

const logger = createLogger('ScalewayProvider')

async function applyResponseFormat(
  payload: ChatCompletionPayload,
  messages: ChatCompletionMessageParam[],
  responseFormat: NonNullable<ProviderRequest['responseFormat']>
): Promise<ChatCompletionMessageParam[]> {
  payload.response_format = buildJsonSchemaResponseFormat(responseFormat)
  return messages
}

export const scalewayProvider: ProviderConfig = {
  id: 'scaleway',
  name: 'Scaleway',
  description: 'Open models hosted in Europe via Scaleway Generative APIs (bring your own key)',
  version: '1.0.0',
  models: getProviderModels('scaleway'),
  defaultModel: getProviderDefaultModel('scaleway'),

  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    if (!request.apiKey) throw new UserFailure('API key is required for Scaleway')

    const client = new OpenAI({
      ...openAICompatTransport(),
      fetch: outboundFetch,
      apiKey: request.apiKey,
      baseURL: resolveScalewayBaseUrl(request.byokBaseUrl),
    })

    return executeChatCompletionRequest(request, {
      providerId: 'scaleway',
      providerName: 'Scaleway',
      client,
      requestedModel: request.model.replace(/^scaleway\//i, ''),
      reportedModel: request.model,
      logger,
      applyResponseFormat,
      reasoningFields: ['reasoning', 'reasoning_content'],
      recordPendingUsage: true,
    })
  },
}
