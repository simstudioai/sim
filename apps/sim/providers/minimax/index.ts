import { createLogger } from '@sim/logger'
import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import type { ReasoningEffort } from 'openai/resources/shared'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type { StreamingExecution } from '@/executor/types'
import {
  getModelCapabilities,
  getProviderDefaultModel,
  getProviderModels,
  supportsForcedToolUse,
} from '@/providers/models'
import {
  type ChatCompletionPayload,
  executeChatCompletionRequest,
} from '@/providers/openai-compat/chat-completions'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'
import { generateSchemaInstructions } from '@/providers/utils'

const logger = createLogger('MiniMaxProvider')

/** MiniMax international platform (platform.minimax.io) Chat Completions endpoint. */
const MINIMAX_BASE_URL = 'https://api.minimax.io/v1'

/** Catalog ids mapped to the model names MiniMax's Chat Completions endpoint accepts. */
const MINIMAX_MODELS: Record<string, string> = {
  'minimax/minimax-m3.1-flash': 'MiniMax-M3.1-Flash',
  'minimax/minimax-m3': 'MiniMax-M3',
}

function resolveMiniMaxModel(model: string): string {
  return MINIMAX_MODELS[model.toLowerCase()] ?? model.replace(/^minimax\//i, '')
}

/** The effort the request asks for, when the model declares that level. */
function resolveReasoningEffort(request: ProviderRequest): ReasoningEffort | undefined {
  const effort = request.reasoningEffort
  if (!effort || effort === 'auto') return undefined
  const levels = getModelCapabilities(request.model)?.reasoningEffort?.values
  return levels?.includes(effort) ? (effort as ReasoningEffort) : undefined
}

/** MiniMax documents no `response_format`, so schemas travel as prompt instructions. */
async function applyResponseFormat(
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

export const minimaxProvider: ProviderConfig = {
  id: 'minimax',
  name: 'MiniMax',
  description: "MiniMax's M-series models via an OpenAI-compatible API",
  version: '1.0.0',
  models: getProviderModels('minimax'),
  defaultModel: getProviderDefaultModel('minimax'),
  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    if (!request.apiKey) throw new Error('API key is required for MiniMax')
    const client = new OpenAI({
      ...openAICompatTransport(),
      fetch: outboundFetch,
      apiKey: request.apiKey,
      baseURL: MINIMAX_BASE_URL,
    })
    const tools = supportsForcedToolUse(request.model)
      ? request.tools
      : request.tools?.map((tool) =>
          tool.usageControl === 'force' ? { ...tool, usageControl: 'auto' as const } : tool
        )
    const reasoningEffort = resolveReasoningEffort(request)
    return executeChatCompletionRequest(
      { ...request, tools },
      {
        providerId: 'minimax',
        providerName: 'MiniMax',
        client,
        requestedModel: resolveMiniMaxModel(request.model),
        reportedModel: request.model,
        logger,
        applyResponseFormat,
        reasoningFields: ['reasoning_content'],
        recordPendingUsage: true,
        requestFields: {
          reasoning_split: true,
          ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        },
      }
    )
  },
}
