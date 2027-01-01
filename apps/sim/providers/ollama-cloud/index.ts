import { createLogger } from '@sim/logger'
import OpenAI from 'openai'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type { StreamingExecution } from '@/executor/types'
import { inheritConversationGenerationContext } from '@/providers/conversation-generation'
import { getProviderDefaultModel, getProviderModels } from '@/providers/models'
import { executeOllamaProviderRequest } from '@/providers/ollama/core'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'

const logger = createLogger('OllamaCloudProvider')

/** Ollama Cloud OpenAI-compatible endpoint. BYOK only — Sim never hosts a key or bills usage. */
const OLLAMA_CLOUD_BASE_URL = 'https://ollama.com/v1'

export const ollamaCloudProvider: ProviderConfig = {
  id: 'ollama-cloud',
  name: 'Ollama Cloud',
  description: 'Hosted open-source models via Ollama Cloud (bring your own key)',
  version: '1.0.0',
  models: getProviderModels('ollama-cloud'),
  defaultModel: getProviderDefaultModel('ollama-cloud'),

  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    const apiKey = request.apiKey
    if (!apiKey) {
      throw new UserFailure('API key is required for Ollama Cloud')
    }

    const requestedModel = request.model.replace(/^ollama-cloud\//i, '')

    return executeOllamaProviderRequest(
      inheritConversationGenerationContext(request, { ...request, model: requestedModel }),
      {
        providerId: 'ollama-cloud',
        providerLabel: 'Ollama Cloud',
        createClient: () =>
          new OpenAI({
            ...openAICompatTransport(),
            fetch: outboundFetch,
            apiKey,
            baseURL: OLLAMA_CLOUD_BASE_URL,
          }),
        logger,
      }
    )
  },
}
