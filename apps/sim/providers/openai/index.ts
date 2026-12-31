import { createLogger } from '@sim/logger'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type { StreamingExecution } from '@/executor/types'
import { executeEvaluation } from '@/providers/evaluation/execute'
import { getProviderDefaultModel, getProviderModels } from '@/providers/models'
import { openaiDecisionsAdapter } from '@/providers/openai/decisions'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'
import { executeResponsesProviderRequest } from './core'

const logger = createLogger('OpenAIProvider')
const responsesEndpoint = 'https://api.openai.com/v1/responses'

export const openaiProvider: ProviderConfig = {
  id: 'openai',
  name: 'OpenAI',
  description: "OpenAI's GPT models",
  version: '1.0.0',
  models: getProviderModels('openai'),
  defaultModel: getProviderDefaultModel('openai'),

  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    if (request.evaluation) return executeEvaluation(request, openaiDecisionsAdapter)

    if (!request.apiKey) {
      throw new UserFailure('API key is required for OpenAI')
    }

    return executeResponsesProviderRequest(request, {
      providerId: 'openai',
      providerLabel: 'OpenAI',
      modelName: request.model,
      endpoint: responsesEndpoint,
      headers: {
        Authorization: `Bearer ${request.apiKey}`,
        'Content-Type': 'application/json',
        'OpenAI-Beta': 'responses=v1',
      },
      logger,
      fetch: outboundFetch,
    })
  },
}
