import { createLogger } from '@sim/logger'
import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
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
import { buildJsonSchemaResponseFormat } from '@/providers/response-format'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'
import { generateSchemaInstructions } from '@/providers/utils'

const logger = createLogger('AlibabaProvider')

/**
 * Model Studio's Singapore (International) OpenAI-compatible endpoint. API keys are bound to
 * the region they were created in, so only Singapore keys authenticate here.
 */
const MODEL_STUDIO_BASE_URL = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'

/** Native `json_schema` on the models that document it; the open Qwen3.8 models get prompt instructions. */
async function applyResponseFormat(
  payload: ChatCompletionPayload,
  messages: ChatCompletionMessageParam[],
  responseFormat: NonNullable<ProviderRequest['responseFormat']>,
  model: string
): Promise<ChatCompletionMessageParam[]> {
  if (getModelCapabilities(model)?.nativeStructuredOutputs) {
    payload.response_format = buildJsonSchemaResponseFormat(responseFormat)
    return messages
  }
  return [
    ...messages,
    {
      role: 'user',
      content: generateSchemaInstructions(responseFormat.schema, responseFormat.name),
    },
  ]
}

type ReasoningEffort = NonNullable<ChatCompletionPayload['reasoning_effort']>

/**
 * Maps the Agent block's thinking settings onto Model Studio's request fields. Qwen models
 * reject a named `tool_choice` while thinking, so a request that forces a tool turns thinking
 * off for every call it makes.
 */
function buildThinkingFields(
  request: ProviderRequest,
  forcesTool: boolean
): { enable_thinking?: boolean; reasoning_effort?: ReasoningEffort } {
  if (forcesTool) return { enable_thinking: false }

  const capabilities = getModelCapabilities(request.model)
  const effort = request.reasoningEffort
  if (effort && capabilities?.reasoningEffort?.values.includes(effort)) {
    return { reasoning_effort: effort as ReasoningEffort }
  }
  if (capabilities?.thinking) {
    if (request.thinkingLevel === 'none') return { enable_thinking: false }
    if (request.thinkingLevel === 'enabled') return { enable_thinking: true }
  }
  return {}
}

/**
 * Alibaba Cloud Model Studio (DashScope) Qwen models over the shared Chat Completions path.
 * Thinking streams on `reasoning_content`, separate from the answer in `content`. Models that
 * always think (`forcedToolUse: false`) run forced tools with automatic tool choice instead.
 */
export const alibabaProvider: ProviderConfig = {
  id: 'alibaba',
  name: 'Alibaba Cloud',
  description: 'Qwen models via Alibaba Cloud Model Studio',
  version: '1.0.0',
  models: getProviderModels('alibaba'),
  defaultModel: getProviderDefaultModel('alibaba'),
  executeRequest: async (
    request: ProviderRequest
  ): Promise<ProviderResponse | StreamingExecution> => {
    if (!request.apiKey) throw new Error('API key is required for Alibaba Cloud')
    const client = new OpenAI({
      ...openAICompatTransport(),
      fetch: outboundFetch,
      apiKey: request.apiKey,
      baseURL: MODEL_STUDIO_BASE_URL,
    })
    const canForceTools = supportsForcedToolUse(request.model)
    const tools = canForceTools
      ? request.tools
      : request.tools?.map((tool) =>
          tool.usageControl === 'force' ? { ...tool, usageControl: 'auto' as const } : tool
        )
    const forcesTool = Boolean(tools?.some((tool) => tool.usageControl === 'force'))
    if (forcesTool) {
      logger.info('Disabling Qwen thinking for a forced-tool request', { model: request.model })
    }
    return executeChatCompletionRequest(
      { ...request, tools },
      {
        providerId: 'alibaba',
        providerName: 'Alibaba Cloud',
        client,
        requestedModel: request.model,
        reportedModel: request.model,
        logger,
        applyResponseFormat,
        reasoningFields: ['reasoning_content'],
        recordPendingUsage: true,
        requestFields: buildThinkingFields(request, forcesTool),
      }
    )
  },
}
