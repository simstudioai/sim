import { createLogger } from '@sim/logger'
import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import type { StreamingExecution } from '@/executor/types'
import {
  getProviderDefaultModel,
  getProviderModels,
  getReasoningEffortValuesForModel,
  getThinkingCapability,
  toGatewayModelId,
} from '@/providers/models'
import {
  type ChatCompletionPayload,
  executeChatCompletionRequest,
} from '@/providers/openai-compat/chat-completions'
import { applyPromptSchema } from '@/providers/openai-compat/prompt-schema'
import { buildJsonSchemaResponseFormat } from '@/providers/response-format'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'
import { describeModelLevel } from '@/providers/utils'

const logger = createLogger('VercelAIGatewayProvider')

/** Vercel AI Gateway OpenAI-compatible endpoint. BYOK only: Sim never hosts a key or bills usage. */
const VERCEL_AI_GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh/v1'

type ReasoningEffort = NonNullable<ChatCompletionPayload['reasoning_effort']>

/** Levels the gateway accepts as `reasoning_effort`. Toggles such as `enabled` are not levels. */
const GATEWAY_REASONING_LEVELS: ReadonlySet<string> = new Set([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
])

/**
 * `value` when the model declares it. A toggle model's `disabled` maps to `none`, the gateway's off
 * switch; its `enabled` has no level, so it sends nothing.
 */
function pickDeclaredLevel(
  value: string | undefined,
  declared: readonly string[] | null | undefined
): string | undefined {
  if (!value || !declared?.includes(value)) return undefined
  return value === 'disabled' ? 'none' : value
}

/**
 * The level to send as `reasoning_effort`, which the gateway converts for each upstream (an effort
 * on OpenAI, adaptive effort or a token budget on Claude, a thinking level or budget on Gemini).
 * Reasoning effort wins when set, else thinking level. Thinking Level always offers `none`, and it
 * goes through for any model that thinks: the gateway turns it into the upstream's off switch, or
 * its lowest setting where thinking can't be turned off. Unset, `auto`, `enabled` and undeclared
 * levels send nothing, so the upstream keeps its default. A declared level the gateway doesn't list
 * for that id is adjusted by the gateway, never refused.
 */
function resolveReasoningEffort(request: ProviderRequest): ReasoningEffort | undefined {
  const thinkingLevels = getThinkingCapability(request.model)?.levels
  const level =
    pickDeclaredLevel(request.reasoningEffort, getReasoningEffortValuesForModel(request.model)) ??
    (request.thinkingLevel === 'none' && thinkingLevels
      ? 'none'
      : pickDeclaredLevel(request.thinkingLevel, thinkingLevels))
  return level && GATEWAY_REASONING_LEVELS.has(level) ? (level as ReasoningEffort) : undefined
}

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
      throw new UserFailure('API key is required for Vercel AI Gateway')
    }

    const client = new OpenAI({
      ...openAICompatTransport(),
      fetch: outboundFetch,
      apiKey: request.apiKey,
      baseURL: VERCEL_AI_GATEWAY_BASE_URL,
    })

    const requestedModel = toGatewayModelId(request.model)
    const reasoningEffort = resolveReasoningEffort(request)

    logger.info('Preparing Vercel AI Gateway request', {
      model: requestedModel,
      hasSystemPrompt: !!request.systemPrompt,
      hasMessages: !!request.messages?.length,
      hasTools: !!request.tools?.length,
      toolCount: request.tools?.length || 0,
      hasResponseFormat: !!request.responseFormat,
      stream: !!request.stream,
      reasoningEffort: describeModelLevel(reasoningEffort),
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
      ...(reasoningEffort ? { requestFields: { reasoning_effort: reasoningEffort } } : {}),
    })
  },
}
