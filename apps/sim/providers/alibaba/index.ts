import { createLogger } from '@sim/logger'
import OpenAI from 'openai'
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
import { applyPromptSchema } from '@/providers/openai-compat/prompt-schema'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'

const logger = createLogger('AlibabaProvider')

/**
 * Model Studio's Singapore (International) OpenAI-compatible endpoint. API keys are bound to
 * the region they were created in, so only Singapore keys authenticate here.
 */
const MODEL_STUDIO_BASE_URL = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'

type ReasoningEffort = NonNullable<ChatCompletionPayload['reasoning_effort']>

/**
 * Open-weight Qwen models that think only on streaming calls: Model Studio rejects a
 * non-streaming call with thinking on ("parameter.enable_thinking only support stream call").
 * Their non-streaming calls (the tool loop, the structured-output and iteration-cap final
 * calls, and every `stream: false` request) turn thinking off, trading reasoning on those
 * calls for a request that cannot fail on the mode.
 */
const STREAM_ONLY_THINKING_MODELS: ReadonlySet<string> = new Set(['qwen3.8-27b'])

/**
 * Maps the Agent block's thinking settings onto Model Studio's request fields for one call.
 * Qwen models reject a named `tool_choice` while thinking, so a request that forces a tool
 * turns thinking off for every call it makes. Effort `none` always becomes
 * `enable_thinking: false`, never `reasoning_effort: 'none'`.
 */
function buildThinkingFields(
  request: ProviderRequest,
  forcesTool: boolean,
  stream: boolean
): { enable_thinking?: boolean; reasoning_effort?: ReasoningEffort } {
  if (forcesTool) return { enable_thinking: false }
  if (!stream && STREAM_ONLY_THINKING_MODELS.has(request.model.toLowerCase())) {
    return { enable_thinking: false }
  }

  const capabilities = getModelCapabilities(request.model)
  const effort = request.reasoningEffort
  if (effort && capabilities?.reasoningEffort?.values.includes(effort)) {
    if (effort === 'none') return { enable_thinking: false }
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
 *
 * Structured output always travels as prompt instructions, never `response_format`: Model
 * Studio's structured-output guide says JSON Schema is not yet supported for Singapore-region
 * models (the only region this endpoint serves), contradicting the per-model pages, and
 * image input silently downgrades `json_schema` to unconstrained `json_object`.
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
        applyResponseFormat: applyPromptSchema,
        reasoningFields: ['reasoning_content'],
        recordPendingUsage: true,
        requestFields: ({ stream }) => buildThinkingFields(request, forcesTool, stream),
      }
    )
  },
}
