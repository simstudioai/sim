import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { getApiKeyWithBYOK, MissingApiKeyError, type ProviderKeySource } from '@/lib/api-key/byok'
import { HostedKeyRequiresPaidPlanError } from '@/lib/billing/core/hosted-key-access'
import { env, envNumber } from '@/lib/core/config/env'
import type { ConversationUsageTotal } from '@/lib/memory/conversation-types'
import { filterModelSafeWorkspaceFileAttachments } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { appendUnavailableAttachmentNotice } from '@/lib/uploads/utils/model-input'
import { resolveFallbackTuning } from '@/lib/workflows/blocks/fallback-models'
import type { StreamingExecution } from '@/executor/types'
import {
  continuePendingConversationCalls,
  restoreConversationNativeMessages,
} from '@/providers/conversation-continuation'
import {
  bindConversationGenerationCompactor,
  bindConversationGenerationPrompt,
} from '@/providers/conversation-generation'
import {
  bindConversationRequestContext,
  getConversationBinding,
} from '@/providers/conversation-history'
import { isConversationHistoryNotice } from '@/providers/conversation-metadata'
import { createAgentConversationCompactor } from '@/providers/conversation-summary'
import {
  applyModelCostPolicy,
  applySegmentCostPolicy,
  calculateBillableModelCost,
  installStreamingCostPolicy,
  type ModelCost,
  type ModelCostPolicy,
  notBilledCost,
  resolveModelCostPolicy,
  withoutToolCost,
} from '@/providers/cost-policy'
import {
  attachLargeFileRemoteUrls,
  type ProviderFileRemoval,
  uploadLargeFilesToProvider,
} from '@/providers/file-attachments.server'
import {
  attributeProviderKeyRejection,
  attributeStreamedKeyRejection,
} from '@/providers/key-rejection'
import {
  getModelSuccessor,
  isEvaluationModel,
  isKnownModelId,
  supportsTemperature,
} from '@/providers/models'
import { getProviderExecutor } from '@/providers/registry'
import {
  addSettledCost,
  recordJournaledModelCost,
  releaseHeldCallCost,
} from '@/providers/run-usage-limit'
import {
  type ProviderRuntimeContext,
  runWithProviderRuntimeContext,
} from '@/providers/runtime-context'
import { isStreamingExecution } from '@/providers/streaming-execution'
import {
  assignProviderToolIdentities,
  projectProviderResponseToolIdentities,
  projectStreamingExecutionToolIdentities,
} from '@/providers/tool-identity'
import { getProviderToolModelInputRegistry } from '@/providers/tool-input-provenance'
import type { ProviderId, ProviderRequest, ProviderResponse } from '@/providers/types'
import {
  generateStructuredOutputInstructions,
  getModelPricing,
  sumToolCosts,
  supportsPromptCaching,
  supportsReasoningEffort,
  supportsThinking,
  supportsVerbosity,
} from '@/providers/utils'

const logger = createLogger('Providers')

function addPriorConversationUsage(
  response: { tokens?: ProviderResponse['tokens']; cost?: ModelCost },
  prior: ConversationUsageTotal
): void {
  const tokens = response.tokens ?? {}
  response.tokens = {
    input: (tokens.input ?? 0) + prior.tokens.input,
    output: (tokens.output ?? 0) + prior.tokens.output,
    cacheRead: (tokens.cacheRead ?? 0) + (prior.tokens.cacheRead ?? 0),
    cacheWrite: (tokens.cacheWrite ?? 0) + (prior.tokens.cacheWrite ?? 0),
    total:
      (tokens.total ??
        (tokens.input ?? 0) +
          (tokens.output ?? 0) +
          (tokens.cacheRead ?? 0) +
          (tokens.cacheWrite ?? 0)) +
      prior.tokens.input +
      prior.tokens.output +
      (prior.tokens.cacheRead ?? 0) +
      (prior.tokens.cacheWrite ?? 0),
  }
  const cost = response.cost ?? notBilledCost()
  response.cost = {
    ...cost,
    input: cost.input + prior.cost.input,
    output: cost.output + prior.cost.output,
    toolCost: (cost.toolCost ?? 0) + prior.cost.toolCost,
    total: cost.total + prior.cost.total,
  }
}

async function prepareProviderFileAttachments(request: ProviderRequest): Promise<ProviderRequest> {
  const evaluationFiles = request.evaluation?.files ?? []
  const attachments = [
    ...(request.messages ?? []).flatMap((message) => message.files ?? []),
    ...evaluationFiles,
  ]
  if (attachments.length === 0) return request

  let safeAttachments: typeof attachments
  try {
    safeAttachments = await filterModelSafeWorkspaceFileAttachments(attachments, {
      workspaceId: request.workspaceId,
      ...(request.userId ? { actorUserId: request.userId } : {}),
    })
  } catch (error) {
    logger.error('Workspace file secret provenance could not be verified', {
      attachmentCount: attachments.length,
      error: toError(error).message,
    })
    throw new Error('File attachments could not be verified for model use')
  }

  if (safeAttachments.length === attachments.length) return request
  const safe = new Set(safeAttachments)
  // A decision has no message to carry a notice, and an answer about some of its files is wrong.
  const withheld = evaluationFiles.find((file) => !safe.has(file))
  if (withheld) {
    throw new Error(`File "${withheld.name}" could not be verified for model use`)
  }
  logger.warn('Omitting model attachments with unsafe secret provenance', {
    attachmentCount: attachments.length,
    omittedCount: attachments.length - safeAttachments.length,
  })
  return {
    ...request,
    messages: request.messages?.map((message) => {
      if (!message.files) return message
      const files = message.files.filter((file) => safe.has(file))
      const omittedCount = message.files.length - files.length
      if (omittedCount === 0) return message
      return {
        ...message,
        content: appendUnavailableAttachmentNotice(message.content, omittedCount),
        files: files.length > 0 ? files : undefined,
      }
    }),
  }
}

/**
 * Maximum model round trips in an Agent block's tool-call loop. Unbounded by
 * default: the loop runs until the model stops calling tools, bounded only by
 * the execution timeout (none when billing is disabled and no timeout env var is
 * set) and usage limits. Set the `MAX_TOOL_ITERATIONS` env var to a positive
 * integer to impose a ceiling; any other value leaves it unbounded.
 */
export const MAX_TOOL_ITERATIONS = envNumber(env.MAX_TOOL_ITERATIONS, Number.POSITIVE_INFINITY, {
  min: 1,
  integer: true,
})

/**
 * Normalizes a model-tuning level that may have arrived from a variable or block reference
 * rather than a picker. Every level a model declares is lower-case, so trimming and
 * lower-casing lets a reference resolve to `"High"` or `" high "` and still apply. A level
 * that resolves to nothing becomes `undefined` so the field reads as untouched instead of
 * sending an empty string the provider rejects.
 */
function normalizeModelLevel(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  return normalized || undefined
}

function sanitizeRequest(request: ProviderRequest): ProviderRequest {
  const sanitizedRequest = { ...request }
  const model = sanitizedRequest.model

  sanitizedRequest.reasoningEffort = normalizeModelLevel(sanitizedRequest.reasoningEffort)
  sanitizedRequest.verbosity = normalizeModelLevel(sanitizedRequest.verbosity)
  sanitizedRequest.thinkingLevel = normalizeModelLevel(sanitizedRequest.thinkingLevel)

  /**
   * A model absent from the catalogue is unknown, not known-incapable. The model field is an
   * editable combobox, so a model newer than `models.ts` reaches this point routed by pattern
   * and executing normally — discarding its levels on the strength of a list that has not
   * caught up loses a setting the provider would have honoured. Those levels are forwarded and
   * the provider decides. Models the catalogue does know, and every dynamic-provider id, keep
   * the protective drop.
   */
  const isCatalogued = Boolean(model) && isKnownModelId(model)

  if (model && isCatalogued && !supportsTemperature(model)) {
    sanitizedRequest.temperature = undefined
  }

  if (model && isCatalogued && !supportsReasoningEffort(model)) {
    sanitizedRequest.reasoningEffort = undefined
  }

  if (model && isCatalogued && !supportsVerbosity(model)) {
    sanitizedRequest.verbosity = undefined
  }

  if (model && isCatalogued && !supportsThinking(model)) {
    sanitizedRequest.thinkingLevel = undefined
  }

  if (model && !supportsPromptCaching(model)) {
    sanitizedRequest.promptCaching = undefined
  }

  return sanitizedRequest
}

/**
 * Points a request for a retired model at the successor its catalog entry names, so a
 * workflow pinned to it keeps running. The request's tuning carries over the way it does
 * to a fallback model: kept where the successor accepts it, left to the provider default
 * where it does not, and temperature and max tokens clamped to the successor's caps.
 * Everything after this — key resolution, pricing, the response's `model` — sees the
 * successor.
 */
function retargetRetiredModel(request: ProviderRequest): ProviderRequest {
  const successor = getModelSuccessor(request.model)
  if (!successor) return request
  const { adjustments, ...tuning } = resolveFallbackTuning(
    { model: successor },
    request.model,
    request
  )
  logger.info('Retired model runs on its successor', {
    retiredModel: request.model,
    model: successor,
    adjustments,
  })
  return {
    ...request,
    ...tuning,
    temperature: tuning.temperature === undefined ? undefined : Number(tuning.temperature),
    maxTokens: tuning.maxTokens === undefined ? undefined : Number(tuning.maxTokens),
    model: successor,
  }
}

function isReadableStream(response: any): response is ReadableStream {
  return response instanceof ReadableStream
}

/**
 * Applies the shared model-cost policy to a streaming response.
 *
 * The streaming and non-streaming paths must charge identically for the same
 * model and tokens, but streaming providers write their cost from inside the
 * stream drain — long after this function returns — so the policy is installed
 * on the live output object rather than applied to a value.
 */
function applyStreamingCostPolicy(
  response: StreamingExecution,
  policy: ModelCostPolicy,
  additionalToolCost?: () => number
): void {
  const output = response.execution?.output
  if (!output || typeof output !== 'object') {
    logger.warn('Streaming output unavailable at intercept time; cost policy not applied')
    return
  }

  installStreamingCostPolicy(output, policy, additionalToolCost)

  const segments = output.providerTiming?.timeSegments
  if (Array.isArray(segments)) {
    applySegmentCostPolicy(segments, policy)
  }
}

export async function executeProviderRequest(
  providerId: string,
  requested: ProviderRequest,
  runtimeContext?: ProviderRuntimeContext
): Promise<ProviderResponse | ReadableStream | StreamingExecution> {
  const request = retargetRetiredModel(requested)
  const provider = await getProviderExecutor(providerId as ProviderId)
  if (!provider) {
    throw new Error(`Provider not found: ${providerId}`)
  }

  if (!provider.executeRequest) {
    throw new Error(`Provider ${providerId} does not implement executeRequest`)
  }

  if (isEvaluationModel(request.model) !== Boolean(request.evaluation)) {
    throw new Error('The selected model and request must use the same evaluation or chat modality')
  }

  let resolvedRequest: ProviderRequest = { ...sanitizeRequest(request), byokBaseUrl: undefined }
  let isBYOK = false
  let keySource: ProviderKeySource | undefined

  if (request.workspaceId) {
    try {
      const result = await getApiKeyWithBYOK(
        providerId,
        request.model,
        request.workspaceId,
        request.apiKey,
        request.abortSignal,
        runtimeContext?.executionContext?.metadata.billingAttribution
      )
      resolvedRequest = {
        ...resolvedRequest,
        apiKey: result.apiKey,
        byokBaseUrl: result.baseUrl ?? undefined,
      }
      isBYOK = result.isBYOK
      keySource = result.source
      logger.info('API key resolved', {
        provider: providerId,
        model: request.model,
        workspaceId: request.workspaceId,
        isBYOK,
      })
    } catch (error) {
      const details = { provider: providerId, model: request.model, error: toError(error).message }
      // A free payer refused Sim's hosted key is an expected outcome, not a fault.
      if (error instanceof HostedKeyRequiresPaidPlanError) {
        logger.info('Hosted key refused for a free payer', details)
      } else if (error instanceof MissingApiKeyError) {
        logger.info('No API key for the model', details)
      } else {
        logger.error('Failed to resolve API key:', details)
      }
      throw error
    }
  }

  resolvedRequest.isBYOK = isBYOK
  const sanitizedRequest = resolvedRequest

  if (
    typeof sanitizedRequest.responseFormat === 'string' &&
    sanitizedRequest.responseFormat === ''
  ) {
    logger.info('Empty response format provided, ignoring it')
    sanitizedRequest.responseFormat = undefined
  }

  const modelSafeRequest = await prepareProviderFileAttachments(sanitizedRequest)
  const toolIdentities = assignProviderToolIdentities(modelSafeRequest.tools)
  const failedFunctionToolCost = { total: 0 }
  // A conversation summary charges its parent request, so a stop after compaction bills it.
  const settledCost = runtimeContext?.settledCost ?? { input: 0, output: 0, total: 0 }
  const requestRuntimeContext: ProviderRuntimeContext = {
    ...runtimeContext,
    ...(runtimeContext?.agentConversation
      ? {
          conversationProvider: {
            providerId: providerId as ProviderId,
            binding: getConversationBinding(providerId as ProviderId, modelSafeRequest),
          },
        }
      : {}),
    failedFunctionToolCost,
    settledCost,
    ...(toolIdentities.toolIdByWireId.size > 0
      ? {
          toolIdByWireId: new Map([
            ...(runtimeContext?.toolIdByWireId ?? []),
            ...toolIdentities.toolIdByWireId,
          ]),
        }
      : {}),
  }

  if (modelSafeRequest.responseFormat) {
    const structuredOutputInstructions = generateStructuredOutputInstructions(
      modelSafeRequest.responseFormat
    )
    if (structuredOutputInstructions.trim()) {
      const originalPrompt = modelSafeRequest.systemPrompt || ''
      modelSafeRequest.systemPrompt = `${originalPrompt}\n\n${structuredOutputInstructions}`.trim()
      logger.info('Added structured output instructions to system prompt')
    }
  }

  let priorConversationUsage: ConversationUsageTotal | undefined
  let cachedFinalResponse: ProviderResponse | undefined
  const response = await runWithProviderRuntimeContext(requestRuntimeContext, async () => {
    bindConversationRequestContext(modelSafeRequest, requestRuntimeContext)
    const session = runtimeContext?.agentConversation
    const final = session?.getFinalResponse()
    if (session && !final) {
      const binding = requestRuntimeContext.conversationProvider!.binding
      modelSafeRequest.resolveToolInvocationId = (wireId, toolId) =>
        session.resolveInvocationId(wireId, toolId)
      const replayRegistries = new Set([
        runtimeContext?.resolvedSecretTraceRegistry,
        ...(modelSafeRequest.tools ?? []).map(getProviderToolModelInputRegistry),
      ])
      for (const registry of replayRegistries) {
        if (registry) await session.restoreProvenance?.(registry)
      }
      // A continued call's cost is journaled, so the usage read below already counts it.
      const settledBeforeContinuation = settledCost.total
      await continuePendingConversationCalls(modelSafeRequest, session)
      settledCost.total = settledBeforeContinuation
      failedFunctionToolCost.total = 0
      const currentUserMessage = [...(modelSafeRequest.messages ?? [])]
        .reverse()
        .find((message) => message.role === 'user' && !isConversationHistoryNotice(message))
      bindConversationGenerationPrompt(modelSafeRequest, currentUserMessage)
      priorConversationUsage = session.getUsage()
      // A stop bills what success would: this journaled usage plus the request's own steps.
      addSettledCost(settledCost, priorConversationUsage.cost)
      recordJournaledModelCost(requestRuntimeContext, session.turnId, priorConversationUsage)
      bindConversationGenerationCompactor(
        modelSafeRequest,
        createAgentConversationCompactor(
          modelSafeRequest,
          requestRuntimeContext,
          currentUserMessage,
          async (summaryRequest) => {
            const summary = await executeProviderRequest(providerId, summaryRequest, {
              resolvedSecretTraceRegistry: requestRuntimeContext.resolvedSecretTraceRegistry,
              executionContext: requestRuntimeContext.executionContext,
              settledCost,
            })
            if (isStreamingExecution(summary) || isReadableStream(summary))
              throw new Error('Conversation summary did not return a settled response')
            return summary
          },
          (usage) => addPriorConversationUsage(priorConversationUsage!, usage)
        )
      )
      const history = [
        ...(modelSafeRequest.messages ?? []),
        ...session.getMessages(providerId as ProviderId, modelSafeRequest.model, binding),
      ]
      modelSafeRequest.messages = await restoreConversationNativeMessages(
        history,
        providerId as ProviderId,
        modelSafeRequest.model,
        binding,
        session.memoryId,
        modelSafeRequest
      )
    }
    if (final && session) {
      modelSafeRequest.abortSignal?.throwIfAborted()
      const usage = session.getUsage()
      cachedFinalResponse = {
        ...final,
        tokens: {
          ...usage.tokens,
          total:
            usage.tokens.input +
            usage.tokens.output +
            (usage.tokens.cacheRead ?? 0) +
            (usage.tokens.cacheWrite ?? 0),
        },
        cost: {
          ...usage.cost,
          pricing: getModelPricing(final.model) ?? {
            input: 0,
            output: 0,
            updatedAt: new Date(0).toISOString(),
          },
        },
      }
      return cachedFinalResponse
    }
    await attachLargeFileRemoteUrls(modelSafeRequest, providerId, runtimeContext?.executionContext)
    /**
     * A run under a side-effect policy (a dry run, or a workflow test) leaves nothing on the
     * provider account: every file it uploaded is deleted once the call settles, or once an
     * upload fails. Such a run waits for its result and never streams, so the call has settled
     * when it returns here.
     */
    const uploadRemovals: ProviderFileRemoval[] = []
    try {
      await uploadLargeFilesToProvider(
        modelSafeRequest,
        providerId,
        runtimeContext?.executionContext,
        uploadRemovals
      )
      return await provider.executeRequest(modelSafeRequest)
    } catch (error) {
      attributeProviderKeyRejection(error, keySource)
      await releaseHeldCallCost(requestRuntimeContext)
      throw error
    } finally {
      if (runtimeContext?.executionContext?.sideEffects) {
        await Promise.all(uploadRemovals.map((remove) => remove()))
      }
    }
  })

  if (cachedFinalResponse) return cachedFinalResponse

  if (isStreamingExecution(response)) {
    logger.info('Provider returned StreamingExecution', { isBYOK })
    applyStreamingCostPolicy(
      response,
      resolveModelCostPolicy(sanitizedRequest.model, isBYOK),
      () => failedFunctionToolCost.total
    )
    projectStreamingExecutionToolIdentities(response, toolIdentities)
    attributeStreamedKeyRejection(response, keySource)
    if (priorConversationUsage) {
      const prior = priorConversationUsage
      const output = response.execution.output
      let currentTokens = output.tokens
      const costProperty = Object.getOwnPropertyDescriptor(output, 'cost')
      let currentCost = output.cost
      const projectUsage = () => {
        const projected = {
          tokens: currentTokens,
          cost: costProperty?.get ? (costProperty.get.call(output) as ModelCost) : currentCost,
        }
        addPriorConversationUsage(projected, prior)
        return projected
      }
      /** Read-time totals survive cancellation and preserve the provider's late usage writes. */
      Object.defineProperties(output, {
        tokens: {
          get: () => projectUsage().tokens,
          set: (value: ProviderResponse['tokens']) => {
            currentTokens = value
          },
          configurable: true,
          enumerable: true,
        },
        cost: {
          get: () => projectUsage().cost,
          set: (value: ModelCost | undefined) => {
            if (costProperty?.set) costProperty.set.call(output, value)
            else currentCost = value
          },
          configurable: true,
          enumerable: true,
        },
      })
    }
    return response
  }

  if (isReadableStream(response)) {
    logger.info('Provider returned ReadableStream')
    return response
  }

  /**
   * Billed by the model the run asked for, as streamed runs are. The returned name can differ: a
   * vendor answers an alias with a version the catalog may not list yet, and Vertex answers with
   * the bare Gemini id, which Sim hosts.
   */
  const costPolicy = resolveModelCostPolicy(sanitizedRequest.model, isBYOK)
  projectProviderResponseToolIdentities(response, toolIdentities)

  if (response.tokens) {
    const { input: promptTokens = 0, output: completionTokens = 0 } = response.tokens

    /**
     * Any provider that reports cache buckets also prices itself, because only
     * it knows the tiers involved — Anthropic's 5m vs 1h writes cannot be
     * reconstructed from a single `cacheWrite` count. Its cost is therefore
     * authoritative and only the policy is applied on top. The fallback prices
     * providers that report no cache usage at all.
     *
     * Tool cost is stripped either way: it is re-derived from `toolResults`
     * below and must not be counted twice.
     */
    response.cost = response.cost
      ? (applyModelCostPolicy(withoutToolCost(response.cost), costPolicy) as typeof response.cost)
      : calculateBillableModelCost(sanitizedRequest.model, promptTokens, completionTokens, {
          isBYOK,
        })

    if (!costPolicy.billable) {
      logger.info(
        isBYOK
          ? `Not billing model usage for ${response.model} - workspace BYOK key used`
          : `Not billing model usage for ${response.model} - user provided API key or not hosted model`
      )
    }
  }

  // Per-segment model costs are written by trace enrichers regardless of key
  // provenance. Align them with the block-level decision so the displayed
  // breakdown does not contradict the authoritative block cost.
  if (response.timing?.timeSegments) {
    applySegmentCostPolicy(response.timing.timeSegments, costPolicy)
  }

  const toolCost = sumToolCosts(response.toolResults) + failedFunctionToolCost.total
  if (toolCost > 0 && response.cost) {
    // Replaced rather than mutated: a provider-supplied cost can be the same
    // object it also handed to a time segment, and tool cost belongs only to
    // the block total.
    response.cost = {
      ...response.cost,
      toolCost,
      total: response.cost.total + toolCost,
    }
  }

  if (priorConversationUsage) addPriorConversationUsage(response, priorConversationUsage)
  return response
}
