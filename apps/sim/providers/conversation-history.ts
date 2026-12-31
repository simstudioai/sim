import { createHash } from 'node:crypto'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { env } from '@/lib/core/config/env'
import { getOllamaUrl } from '@/lib/core/utils/urls'
import type { ConversationProtocol, ConversationUsage } from '@/lib/memory/conversation-types'
import { getConversationPrefixHash } from '@/providers/conversation-prefix'
import { priceModelUsage, resolveModelCostPolicy } from '@/providers/cost-policy'
import { providerHistoryAdapters } from '@/providers/history-adapters'
import { recordModelStepCost } from '@/providers/run-usage-limit'
import { getProviderRuntimeContext, type ProviderRuntimeContext } from '@/providers/runtime-context'
import type { ProviderId, ProviderRequest, ProviderToolConfig } from '@/providers/types'

const requestContexts = new WeakMap<ProviderRequest, ProviderRuntimeContext>()
const logger = createLogger('ProviderConversationHistory')

export function bindConversationRequestContext(
  request: ProviderRequest,
  context: ProviderRuntimeContext
): void {
  requestContexts.set(request, context)
}

/** Bound requests retain their owner when stream callbacks outlive or cross an ambient context. */
export function getConversationRequestContext(
  request: ProviderRequest
): ProviderRuntimeContext | undefined {
  return requestContexts.get(request) ?? getProviderRuntimeContext()
}

export function isProviderConversationCaptureEnabled(request: ProviderRequest): boolean {
  return Boolean(getConversationRequestContext(request)?.agentConversation)
}

export function getConfiguredConversationToolBinding(tool: ProviderToolConfig): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: tool.id,
        canonicalId: tool.canonicalId,
        params: tool.params,
        parameters: tool.parameters,
        blocked: tool.modelBlockedParams,
        usageControl: tool.usageControl,
        transform: tool.paramsTransform?.toString(),
        jsonShapedParamKeys: tool.jsonShapedParamKeys,
        customInputs: tool.customBlockInputFields,
      })
    )
    .digest('hex')
}

/** The deployment's own server for a provider that has one, used when the request names none. */
function getDeploymentEndpoint(providerId: ProviderId): string | undefined {
  switch (providerId) {
    case 'azure-openai':
      return env.AZURE_OPENAI_ENDPOINT
    case 'azure-anthropic':
      return env.AZURE_ANTHROPIC_ENDPOINT
    case 'vllm':
      return env.VLLM_BASE_URL
    case 'litellm':
      return env.LITELLM_BASE_URL
    case 'ollama':
      return getOllamaUrl()
    default:
      return undefined
  }
}

/** Only the digest is retained; private continuation is bound to account, endpoint and request configuration. */
export function getConversationBinding(providerId: ProviderId, request: ProviderRequest): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        providerId,
        model: request.model,
        endpoint:
          request.byokBaseUrl ?? (request.azureEndpoint || getDeploymentEndpoint(providerId)),
        apiVersion:
          request.azureApiVersion ??
          (providerId === 'azure-openai' ? env.AZURE_OPENAI_API_VERSION : undefined),
        systemPrompt: request.systemPrompt,
        systemMessages: request.messages?.filter((message) => message.role === 'system'),
        context: request.context,
        account: {
          apiKey: request.apiKey,
          // A saved credential signs alone and resolves to new session keys each run, so the
          // credential is the account and inline keys left on the block are not.
          ...(request.bedrockSession
            ? { bedrockCredential: request.bedrockSession.credentialId }
            : { accessKey: request.bedrockAccessKeyId, secretKey: request.bedrockSecretKey }),
        },
        project: request.vertexProject,
        location: request.vertexLocation,
        region: request.bedrockRegion,
        tools: request.tools?.map(getConfiguredConversationToolBinding),
        responseFormat: request.responseFormat,
        reasoningEffort: request.reasoningEffort,
        thinkingLevel: request.thinkingLevel,
      })
    )
    .digest('hex')
}

function priceRequestUsage(request: ProviderRequest, usage: ConversationUsage) {
  return priceModelUsage(
    request.model,
    usage,
    resolveModelCostPolicy(request.model, request.isBYOK)
  )
}

/**
 * Called with a complete provider message, including streaming terminal responses. Its billed
 * cost counts toward the run's usage limit whether or not the Agent keeps a conversation.
 */
export async function captureProviderConversationStep(
  request: ProviderRequest,
  protocol: ConversationProtocol,
  value: unknown,
  usage?: ConversationUsage,
  options?: {
    requestHistory?: readonly unknown[]
    /** Answer retained by the provider when its terminal native message has no text. */
    fallbackAssistantContent?: string
  }
): Promise<void> {
  const runtime = getConversationRequestContext(request)
  const priced = usage ? { usage, cost: priceRequestUsage(request, usage) } : undefined
  if (priced) recordModelStepCost(runtime, priced.cost)
  if (!runtime?.agentConversation || !runtime.conversationProvider) return
  try {
    const captured = providerHistoryAdapters[protocol].capture(value)
    await runtime.agentConversation.captureStep({
      ...captured,
      ...(options?.fallbackAssistantContent !== undefined
        ? {
            assistant: {
              ...captured.assistant,
              content: captured.assistant.content || options.fallbackAssistantContent,
            },
          }
        : {}),
      calls: captured.calls.map((call) => {
        const tool = request.tools?.find((candidate) => candidate.id === call.toolId)
        return {
          ...call,
          ...(tool ? { configuredToolBinding: getConfiguredConversationToolBinding(tool) } : {}),
        }
      }),
      native: {
        ...runtime.conversationProvider,
        protocol,
        model: request.model,
        value,
        ...(options?.requestHistory
          ? { prefixHash: getConversationPrefixHash(options.requestHistory) }
          : {}),
      },
      ...priced,
    })
  } catch {
    logger.warn('Agent conversation capture unavailable')
  }
}

/**
 * Saves model usage outside captured exchanges, including discarded decisions at the tool limit,
 * and counts it toward the run's usage limit.
 * The current provider response already counts these tokens; only a later attempt adds this journal usage.
 */
export async function recordProviderConversationUsage(
  request: ProviderRequest,
  usage: ConversationUsage | undefined
): Promise<void> {
  if (!usage) return
  const runtime = getConversationRequestContext(request)
  const cost = priceRequestUsage(request, usage)
  recordModelStepCost(runtime, cost)
  const session = runtime?.agentConversation
  if (!session?.recordContextUsage) return
  try {
    await session.recordContextUsage({
      tokens: usage,
      cost: { input: cost.input, output: cost.output, total: cost.total, toolCost: 0 },
    })
  } catch {
    logger.warn('Agent conversation usage durability unavailable')
  }
}

/** Validation failures outside tool execution still close their recorded tool call. */
export async function recordProviderConversationToolError(
  request: ProviderRequest,
  providerCallId: string | undefined,
  toolId: string,
  error: unknown
): Promise<void> {
  request.abortSignal?.throwIfAborted()
  try {
    await getConversationRequestContext(request)?.agentConversation?.recordToolError(
      providerCallId,
      toolId,
      getErrorMessage(error)
    )
  } catch {
    logger.warn('Agent tool error durability unavailable')
  }
}
