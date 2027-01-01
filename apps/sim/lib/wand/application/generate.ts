import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { findCause, toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { eq } from 'drizzle-orm'
import { getApiKeyWithBYOK, getBYOKKey } from '@/lib/api-key/byok'
import {
  type BillingAttributionSnapshot,
  checkAttributedBillingBlocks,
  checkAttributedUsageLimits,
  resolveBillingAttribution,
  toBillingContext,
  type UsageLimitScope,
} from '@/lib/billing/core/attribution'
import { HostedKeyRequiresPaidPlanError } from '@/lib/billing/core/hosted-key-access'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { checkAndBillPayerOverageThreshold } from '@/lib/billing/threshold-billing'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { getRotatingApiKey, hasRotatingApiKey } from '@/lib/core/config/api-keys'
import { env } from '@/lib/core/config/env'
import { getCostMultiplier, isBillingEnabled, isHosted } from '@/lib/core/config/env-flags'
import { hostedKeyPool } from '@/lib/core/config/key-pool'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { encodeSSE } from '@/lib/core/utils/sse'
import { enrichSandboxCapabilities } from '@/lib/execution/remote-sandbox/wand-enricher'
import type { StaticPermissionGroupCapability } from '@/lib/permission-groups/capabilities'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { enrichTableSchema } from '@/lib/table/llm/wand'
import { estimateTokenCount } from '@/lib/tokenization'
import { wandOperations } from '@/lib/wand/application/operations'
import {
  type ActiveWorkspaceApplicationContext,
  resolveActiveWorkspaceApplicationContext,
} from '@/lib/workspaces/application/context'
import type { StreamingExecution } from '@/executor/types'
import { executeProviderRequest } from '@/providers'
import {
  priceModelUsage,
  resolveModelCostPolicy,
  resolveProxiedModelCost,
} from '@/providers/cost-policy'
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'
import { getModelCapabilities } from '@/providers/models'
import { priceTokenUsage } from '@/providers/pricing'
import { projectStreamingExecutionToByteStream } from '@/providers/stream-pump'
import { isStreamingExecution } from '@/providers/streaming-execution'
import type { Message, ModelPricing, ProviderId, ProviderResponse } from '@/providers/types'
import { getModelPricing, getProviderFromModel } from '@/providers/utils'

const logger = createLogger('WandGenerate')

/** The model wand prefers wherever OpenAI serves it. */
const OPENAI_WAND_MODEL = 'gpt-6-luna'
/** The deployment name wand calls on Sim's Azure OpenAI resource when none is configured. */
const DEFAULT_AZURE_WAND_DEPLOYMENT = 'gpt-4o'
const WAND_TEMPERATURE = 0.2
const WAND_MAX_OUTPUT_TOKENS = 10_000

/** The model wand calls, with the key it calls it on. */
interface WandTarget {
  model: string
  providerId: ProviderId
  /** Absent where the provider signs or authenticates itself (Bedrock, a self-hosted server). */
  apiKey?: string
  /** The key is the workspace's own, so the call is not billed. */
  isBYOK: boolean
  /** The model name usage is priced and recorded under. */
  billingModel: string
  /** Set for a reasoning model, whose default effort is slow for filling in one field. */
  reasoningEffort?: string
  /**
   * Set only when the key is a workspace BYOK entry with its own endpoint (LiteLLM): the provider
   * layer then resolves that entry's base URL for the workspace, as it does for the Agent block.
   * That second key lookup is the only way a workspace LiteLLM base URL reaches the provider.
   */
  workspaceId?: string
}

/** The provider the deployment lets `model` run on, or `null` when it hides or blacklists it. */
function runnableProvider(model: string): ProviderId | null {
  try {
    return getProviderFromModel(model)
  } catch {
    return null
  }
}

/**
 * Sim's own Azure OpenAI deployment (`AZURE_OPENAI_*`), serving `WAND_OPENAI_MODEL_NAME`,
 * preferred whenever it is configured. Never a workspace key.
 */
function sharedAzureWandTarget(): WandTarget | null {
  const apiKey = env.AZURE_OPENAI_API_KEY
  if (!apiKey || !env.AZURE_OPENAI_ENDPOINT || !env.AZURE_OPENAI_API_VERSION) return null
  const deployment = env.WAND_OPENAI_MODEL_NAME || DEFAULT_AZURE_WAND_DEPLOYMENT
  const model = `azure/${deployment}`
  if (runnableProvider(model) !== 'azure-openai') return null
  return { model, providerId: 'azure-openai', apiKey, isBYOK: false, billingModel: deployment }
}

/** OpenAI on the workspace's BYOK key, else `OPENAI_API_KEY`. */
async function openAIWandTarget(workspaceId: string): Promise<WandTarget | null> {
  if (runnableProvider(OPENAI_WAND_MODEL) !== 'openai') return null
  const target = {
    model: OPENAI_WAND_MODEL,
    providerId: 'openai',
    billingModel: OPENAI_WAND_MODEL,
    reasoningEffort: 'low',
  } as const
  const byok = await getBYOKKey(workspaceId, 'openai')
  if (byok) {
    logger.info('Using BYOK OpenAI key for wand generation')
    return { ...target, apiKey: byok.apiKey, isBYOK: true }
  }
  return env.OPENAI_API_KEY ? { ...target, apiKey: env.OPENAI_API_KEY, isBYOK: false } : null
}

/**
 * The key for the deployment's default model, from the shared resolver the Agent block uses
 * (`getApiKeyWithBYOK`): the workspace's BYOK key, Sim's hosted key, a provider's env key, or the
 * Bedrock and self-hosted-server placeholders. Self-hosted, the provider's platform key pool is
 * offered as the caller's key, since the resolver serves pools only on hosted Sim. A resolver
 * refusal (no key, a free payer on a hosted key) becomes a {@link WandNotConfiguredError}.
 */
async function defaultModelKey(
  providerId: ProviderId,
  model: string,
  workspaceId: string
): Promise<Pick<WandTarget, 'apiKey' | 'isBYOK' | 'workspaceId'>> {
  const pool = hostedKeyPool(providerId)
  const platformKey = !isHosted && hasRotatingApiKey(pool) ? getRotatingApiKey(pool) : undefined
  try {
    const key = await getApiKeyWithBYOK(providerId, model, workspaceId, platformKey)
    return {
      apiKey: key.apiKey,
      isBYOK: key.isBYOK,
      ...(key.baseUrl ? { workspaceId } : {}),
    }
  } catch (error) {
    if (error instanceof UserFailure || error instanceof HostedKeyRequiresPaidPlanError) {
      throw new WandNotConfiguredError(`AI generation runs on ${model}: ${error.message}`)
    }
    throw error
  }
}

/**
 * The model wand calls and its key: Sim's Azure OpenAI deployment when configured, then OpenAI
 * when the deployment allows it and has a key for it (the workspace's or `OPENAI_API_KEY`), then
 * the deployment's default model (`DEFAULT_MODEL`, or the default of the first provider
 * `ALLOWED_MODEL_PROVIDERS` names). Every choice honors `ALLOWED_MODEL_PROVIDERS`,
 * `BLACKLISTED_PROVIDERS` and `BLACKLISTED_MODELS`.
 */
async function resolveWandTarget(workspaceId: string): Promise<WandTarget> {
  const legacy = sharedAzureWandTarget() ?? (await openAIWandTarget(workspaceId))
  if (legacy) return legacy

  const model = resolveDeploymentDefaultModel()
  const providerId = runnableProvider(model)
  if (!providerId) {
    throw new WandNotConfiguredError(
      "AI generation is unavailable because this deployment's ALLOWED_MODEL_PROVIDERS, BLACKLISTED_PROVIDERS or BLACKLISTED_MODELS leave it no model to run."
    )
  }
  const key = await defaultModelKey(providerId, model, workspaceId)
  return { model, providerId, ...key, billingModel: model }
}

interface WandChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

type WandEnricher = (
  workspaceId: string | null,
  context: Record<string, unknown>
) => Promise<string | null>

/** Context each generationType appends to the system prompt. */
const wandEnrichers: Partial<Record<string, WandEnricher>> = {
  timestamp: async () => {
    const now = new Date()
    return `Current date and time context for reference:
- Current UTC timestamp: ${now.toISOString()}
- Current Unix timestamp (seconds): ${Math.floor(now.getTime() / 1000)}
- Current Unix timestamp (milliseconds): ${now.getTime()}
- Current date (UTC): ${now.toISOString().split('T')[0]}
- Current year: ${now.getUTCFullYear()}
- Current month: ${now.getUTCMonth() + 1}
- Current day of month: ${now.getUTCDate()}
- Current day of week: ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][now.getUTCDay()]}

Use this context to calculate relative dates like "yesterday", "last week", "beginning of this month", etc.`
  },

  'table-schema': enrichTableSchema,
  /** JavaScript, Python, and Shell swap prompt text while retaining sandbox enrichment. */
  'javascript-function-body': enrichSandboxCapabilities,
}

/**
 * The permission-group capability that governs the resource an enricher reads. A member whose
 * group withholds it generates without that context rather than reading it through wand.
 */
const wandEnricherCapabilities: Partial<Record<string, StaticPermissionGroupCapability>> = {
  'table-schema': 'tables.use',
}

/**
 * Per-million-token rates for Sim's Azure OpenAI deployment when `WAND_OPENAI_MODEL_NAME` names no
 * catalog model, so a custom deployment name never makes Sim's own Azure calls free.
 */
const UNPRICED_AZURE_WAND_PRICING: ModelPricing = {
  input: 0.005,
  output: 0.015,
  updatedAt: '2026-12-14',
}

/** What a provider call reported using: its tokens and the cost the provider layer priced. */
interface WandUsage {
  tokens?: ProviderResponse['tokens']
  cost?: unknown
}

/**
 * The charge for a wand call. The provider layer prices a call it settles with every cache tier
 * and the billing policy (Sim-hosted models only, at the cost multiplier), so its cost stands,
 * except for a workspace key, which is never billed. Tokens with no provider cost (a stream the
 * client cancelled, whose usage wand estimated, or any response that carries none) and Sim's
 * Azure OpenAI deployment, which the
 * provider prices as `azure/<deployment>`, a model Sim does not host, are priced under the billing
 * model's name with the same shared pricing and policy; an Azure deployment name with no catalog
 * pricing bills at {@link UNPRICED_AZURE_WAND_PRICING}.
 */
function wandCost(target: WandTarget, { tokens, cost }: WandUsage): number {
  if (target.isBYOK) return 0
  const isAzureDeployment = target.model !== target.billingModel
  if (cost !== undefined && !isAzureDeployment) return resolveProxiedModelCost(cost).total
  const usage = {
    input: tokens?.input ?? 0,
    output: tokens?.output ?? 0,
    cacheRead: tokens?.cacheRead ?? 0,
    cacheWrites: [{ tokens: tokens?.cacheWrite ?? 0, inputRateMultiplier: 1 }],
  }
  if (isAzureDeployment && !getModelPricing(target.billingModel)) {
    // Every prompt token at one rate, cached or not.
    const promptTokens = usage.input + usage.cacheRead + (tokens?.cacheWrite ?? 0)
    return priceTokenUsage(
      UNPRICED_AZURE_WAND_PRICING,
      { input: promptTokens, output: usage.output },
      getCostMultiplier()
    ).total
  }
  return priceModelUsage(target.billingModel, usage, resolveModelCostPolicy(target.billingModel))
    .total
}

/**
 * Token usage for a stream the client cancelled: the provider stops before it reports usage, so
 * the prompt and the answer streamed so far are estimated, as streaming block logs are when a
 * provider reports none (`@/lib/tokenization`).
 */
function estimateCancelledUsage(
  target: WandTarget,
  systemPrompt: string,
  messages: Message[],
  streamedText: string
): WandUsage {
  const prompt = [systemPrompt, ...messages.map((message) => message.content ?? '')].join('\n')
  const input = estimateTokenCount(prompt, target.providerId).count
  const output = estimateTokenCount(streamedText, target.providerId).count
  return { tokens: { input, output, total: input + output } }
}

/** Records a wand call's usage and charge against the workspace when billing is enabled. */
async function updateUserStatsForWand(
  billingAttribution: BillingAttributionSnapshot,
  target: WandTarget,
  usage: WandUsage,
  requestId: string
): Promise<void> {
  const { tokens } = usage
  if (!isBillingEnabled || !tokens) {
    return
  }

  const promptTokens = (tokens.input ?? 0) + (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0)
  const completionTokens = tokens.output ?? 0
  if (promptTokens + completionTokens <= 0) {
    return
  }

  try {
    const modelName = target.billingModel
    const costToStore = wandCost(target, usage)

    await recordUsage({
      userId: billingAttribution.actorUserId,
      workspaceId: billingAttribution.workspaceId ?? undefined,
      ...toBillingContext(billingAttribution),
      entries: [
        {
          category: target.isBYOK ? 'model_unbilled' : 'model',
          source: 'wand',
          description: modelName,
          cost: costToStore,
          sourceReference: `wand:${requestId}`,
          metadata: { inputTokens: promptTokens, outputTokens: completionTokens },
        },
      ],
    })

    await checkAndBillPayerOverageThreshold(billingAttribution.billingEntity)
  } catch (error) {
    logger.error('Failed to update user stats for wand usage', error, { requestId })
  }
}

export class WandWorkflowNotFoundError extends OrchestrationError {
  constructor() {
    super('not_found', 'Workflow not found')
    this.name = 'WandWorkflowNotFoundError'
  }
}

/** The workflow a wand request names belongs to no workspace (a deprecated personal workflow). */
export class WandWorkflowDetachedError extends OrchestrationError {
  constructor() {
    super(
      'forbidden',
      'This workflow is not attached to a workspace. Personal workflows are deprecated and cannot be accessed.'
    )
    this.name = 'WandWorkflowDetachedError'
  }
}

/**
 * Wand has no model to call: the deployment's model settings leave none it may run, or it has no
 * credentials for the one it would run.
 */
export class WandNotConfiguredError extends Error {
  constructor(message = 'Wand generation service is not configured.') {
    super(message)
    this.name = 'WandNotConfiguredError'
  }
}

/** The billing gate refused the request; `message` is the client-facing explanation. */
export class WandBillingRefusedError extends Error {
  constructor(
    message: string,
    readonly scope?: UsageLimitScope
  ) {
    super(message)
    this.name = 'WandBillingRefusedError'
  }
}

export class WandEmptyResponseError extends Error {
  constructor() {
    super('Wand response was empty or invalid')
    this.name = 'WandEmptyResponseError'
  }
}

/** A wand call the model provider failed, naming the provider and model it ran on. */
export class WandProviderError extends Error {
  constructor(
    message: string,
    readonly providerId: string,
    readonly model: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'WandProviderError'
  }
}

/** The model provider failed a non-streaming request; `status` is its HTTP status, if it sent one. */
export class WandUpstreamError extends WandProviderError {
  constructor(
    readonly status: number,
    message: string,
    providerId: string,
    model: string,
    options?: ErrorOptions
  ) {
    super(message, providerId, model, options)
    this.name = 'WandUpstreamError'
  }
}

/** The model provider failed to open a stream. */
export class WandStreamStartError extends WandProviderError {
  /** The provider's HTTP status, when its error carried one. */
  readonly status: number | undefined

  constructor(cause: unknown, providerId: string, model: string) {
    super('Failed to create wand stream', providerId, model, { cause })
    this.name = 'WandStreamStartError'
    this.status = upstreamStatus(cause)
  }
}

/** The status in the shared provider layer's `<Provider> API error (<status>): …` messages. */
const PROVIDER_API_ERROR_STATUS = /\bAPI error \((\d{3})\)/

/**
 * The HTTP status a provider failure carries: an SDK error's `status`, an AWS error's
 * `$metadata.httpStatusCode`, or the status the provider layer wrote into its message.
 */
function upstreamStatus(error: unknown): number | undefined {
  let status: number | undefined
  findCause(error, (value): value is Error => {
    if (!(value instanceof Error)) return false
    if ('status' in value && typeof value.status === 'number') {
      status = value.status
    } else if (
      '$metadata' in value &&
      isRecordLike(value.$metadata) &&
      typeof value.$metadata.httpStatusCode === 'number'
    ) {
      status = value.$metadata.httpStatusCode
    } else {
      const match = PROVIDER_API_ERROR_STATUS.exec(value.message)
      if (match) status = Number(match[1])
    }
    return status !== undefined
  })
  return status
}

/**
 * Surfaces a failure the provider attributes to configuration rather than the vendor, such as
 * Bedrock without credentials it may sign with, as the clear refusal it is.
 */
function throwIfUserFailure(error: unknown, target: WandTarget): void {
  const failure = findCause(error, (value): value is UserFailure => value instanceof UserFailure)
  if (failure)
    throw new WandNotConfiguredError(`AI generation runs on ${target.model}: ${failure.message}`)
}

interface GenerateWandInput {
  prompt: string
  systemPrompt?: string
  stream: boolean
  history: WandChatMessage[]
  generationType?: string
  wandContext: Record<string, unknown>
  requestId: string
}

type GenerateWandResult =
  { kind: 'stream'; body: ReadableStream<Uint8Array> } | { kind: 'content'; content: string }

/**
 * Kept apart from `resolveActiveWorkflowApplicationContext`: wand has always accepted archived
 * workflows and answers a workflow without a workspace with its own refusal, not a not-found.
 */
async function resolveWorkflowWorkspaceId(workflowId: string): Promise<string> {
  const [workflowRecord] = await db
    .select({ workspaceId: workflow.workspaceId })
    .from(workflow)
    .where(eq(workflow.id, workflowId))
    .limit(1)
  if (!workflowRecord) {
    logger.warn('Wand workflow not found', { workflowId })
    throw new WandWorkflowNotFoundError()
  }
  if (!workflowRecord.workspaceId) {
    logger.warn('Wand workflow has no workspace; request blocked', { workflowId })
    throw new WandWorkflowDetachedError()
  }
  return workflowRecord.workspaceId
}

/**
 * Relays a provider stream's answer text as `data: {chunk}` events, closing with `data: {done}`
 * and recording usage once the provider has settled it. A failure mid-stream closes with
 * `data: {error, done}` after recording whatever usage the provider reported; a client that
 * cancels is billed on {@link estimateCancelledUsage}.
 */
function relayProviderStream(
  streaming: StreamingExecution,
  recordUsage: (usage: WandUsage) => Promise<void>,
  recordCancelledUsage: (streamedText: string) => Promise<void>
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const answer = projectStreamingExecutionToByteStream(streaming)
  const reader = answer.getReader()

  let cancelled = false
  let streamedText = ''
  let usageRecorded = false
  /** Records the call's usage once: on completion, failure or cancellation, whichever is first. */
  const recordOnce = async (record: () => Promise<void>) => {
    if (usageRecorded) return
    usageRecorded = true
    await record()
  }

  return new ReadableStream({
    async start(controller) {
      let chunkCount = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          const chunk = decoder.decode(value, { stream: true })
          if (!chunk) continue
          chunkCount++
          if (chunkCount === 1) logger.info('Received first content chunk')
          streamedText += chunk
          controller.enqueue(encodeSSE({ chunk }))
        }
        if (cancelled) return
        const tail = decoder.decode()
        if (tail) controller.enqueue(encodeSSE({ chunk: tail }))
        logger.info('Stream completed', { chunkCount })
        await recordOnce(() => recordUsage(streaming.execution.output))
        controller.enqueue(encodeSSE({ done: true }))
        controller.close()
      } catch (streamError) {
        if (cancelled) return
        logger.error('Streaming error', {
          name: streamError instanceof Error ? streamError.name : undefined,
          message: toError(streamError).message || 'Unknown error',
          stack: streamError instanceof Error ? streamError.stack : undefined,
        })

        try {
          await recordOnce(() => recordUsage(streaming.execution.output))
        } catch (usageError) {
          logger.warn('Failed to record usage after stream error', usageError)
        }

        controller.enqueue(encodeSSE({ error: 'Streaming failed', done: true }))
        controller.close()
      } finally {
        reader.releaseLock()
      }
    },
    cancel(reason) {
      cancelled = true
      void reader.cancel(reason).catch(() => {})
      // The provider stops before reporting usage, so the call is billed on an estimate.
      void recordOnce(() => recordCancelledUsage(streamedText)).catch((usageError) =>
        logger.warn('Failed to record usage after the client cancelled', usageError)
      )
    },
  })
}

/** A settled answer streamed as one chunk, for a provider that answered a stream request whole. */
function settledAnswerStream(content: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      if (content) controller.enqueue(encodeSSE({ chunk: content }))
      controller.enqueue(encodeSSE({ done: true }))
      controller.close()
    },
  })
}

/**
 * Generates wand content for a workspace member, billed to that workspace, through the shared
 * provider layer on the model {@link resolveWandTarget} picks. Calls to a vendor leave through the
 * workspace organization's outbound route.
 */
async function executeWandGeneration<I extends GenerateWandInput>({
  principal,
  input,
  context,
}: {
  principal: SessionPrincipal
  input: I
  context: ActiveWorkspaceApplicationContext
}): Promise<GenerateWandResult> {
  const { workspaceId } = context
  const { prompt, history, generationType, wandContext, requestId } = input

  const [billingAttribution, target] = await Promise.all([
    // Wand is an interactive action attributed to the authenticated human.
    resolveBillingAttribution({ actorUserId: principal.userId, workspaceId }),
    resolveWandTarget(workspaceId),
  ])

  // BYOK skips metered caps but still checks the actor and exact workspace
  // payer; non-BYOK applies the complete attributed gate.
  if (target.isBYOK) {
    const blocked = await checkAttributedBillingBlocks(billingAttribution)
    if (blocked.blocked) {
      throw new WandBillingRefusedError(
        blocked.message || 'Account is not in good standing. Please contact support.'
      )
    }
  } else {
    const usage = await checkAttributedUsageLimits(billingAttribution)
    if (usage.isExceeded) {
      throw new WandBillingRefusedError(
        usage.message || 'Usage limit exceeded. Please upgrade your plan to continue.',
        usage.scope
      )
    }
  }

  let finalSystemPrompt =
    input.systemPrompt ||
    'You are a helpful AI assistant. Generate content exactly as requested by the user.'

  if (generationType) {
    const enricher = wandEnrichers[generationType]
    const capability = wandEnricherCapabilities[generationType]
    const withheld =
      capability !== undefined &&
      (await isWorkspaceCapabilityWithheld(principal.userId, workspaceId, capability, {
        grants: principalHoldsGrants(principal, principal.userId),
        organizationId: context.workspaceOrganizationId,
      }))
    if (enricher && !withheld) {
      const enrichment = await enricher(workspaceId, wandContext)
      if (enrichment) {
        finalSystemPrompt += `\n\n${enrichment}`
      }
    }
  }

  if (generationType === 'cron-expression') {
    finalSystemPrompt +=
      '\n\nIMPORTANT: Return ONLY the raw cron expression (e.g., "0 9 * * 1-5"). Do NOT wrap it in markdown code blocks, backticks, or quotes. Do NOT include any explanation or text before or after the expression.'
  }

  // Both the JavaScript and Python function-body prompts share this type, so
  // the reinforcement stays language-neutral.
  if (generationType === 'javascript-function-body') {
    finalSystemPrompt +=
      '\n\nIMPORTANT: Return ONLY the raw function body. Do NOT wrap it in markdown code blocks (no ```javascript, no ```python, no ```). Do NOT include any explanation before or after the code.'
  }

  if (generationType === 'json-object') {
    finalSystemPrompt +=
      '\n\nIMPORTANT: Return ONLY the raw JSON object. Do NOT wrap it in markdown code blocks (no ```json or ```). Do NOT include any explanation or text before or after the JSON. The response must start with { and end with }.'
  }

  // Separate from json-object: that reinforcement demands braces, which would
  // fight a field whose contract is an array.
  if (generationType === 'json-array') {
    finalSystemPrompt +=
      '\n\nIMPORTANT: Return ONLY the raw JSON array. Do NOT wrap it in markdown code blocks (no ```json or ```). Do NOT include any explanation or text before or after the JSON. The response must start with [ and end with ].'
  }

  const messages: Message[] = [
    ...history.filter((msg) => msg.role !== 'system'),
    { role: 'user', content: prompt },
  ]

  const request = {
    model: target.model,
    apiKey: target.apiKey,
    workspaceId: target.workspaceId,
    systemPrompt: finalSystemPrompt,
    messages,
    temperature: WAND_TEMPERATURE,
    reasoningEffort: target.reasoningEffort,
    // Within the model's own output limit where the catalog knows it.
    maxTokens: Math.min(
      WAND_MAX_OUTPUT_TOKENS,
      getModelCapabilities(target.model)?.maxOutputTokens ?? WAND_MAX_OUTPUT_TOKENS
    ),
  }

  const recordWandUsage = (usage: WandUsage) =>
    updateUserStatsForWand(billingAttribution, target, usage, requestId)

  if (input.stream) {
    let result: ProviderResponse | ReadableStream | StreamingExecution
    try {
      logger.info('Starting wand stream', { provider: target.providerId, model: target.model })
      result = await executeProviderRequest(target.providerId, { ...request, stream: true })
    } catch (error) {
      throwIfUserFailure(error, target)
      throw new WandStreamStartError(error, target.providerId, target.model)
    }

    if (result instanceof ReadableStream) {
      throw new WandStreamStartError(
        new Error('The provider returned an untyped stream'),
        target.providerId,
        target.model
      )
    }
    if (isStreamingExecution(result)) {
      return {
        kind: 'stream',
        body: relayProviderStream(result, recordWandUsage, (streamedText) =>
          recordWandUsage(estimateCancelledUsage(target, finalSystemPrompt, messages, streamedText))
        ),
      }
    }
    await recordWandUsage(result)
    return { kind: 'stream', body: settledAnswerStream(result.content) }
  }

  let result: ProviderResponse | ReadableStream | StreamingExecution
  try {
    result = await executeProviderRequest(target.providerId, request)
  } catch (error) {
    throwIfUserFailure(error, target)
    throw new WandUpstreamError(
      upstreamStatus(error) ?? 500,
      toError(error).message,
      target.providerId,
      target.model,
      { cause: error }
    )
  }
  if (result instanceof ReadableStream || isStreamingExecution(result)) {
    throw new WandEmptyResponseError()
  }

  const generatedContent = result.content?.trim()
  if (!generatedContent) {
    logger.error('Wand response was empty or invalid', {
      provider: target.providerId,
      model: target.model,
    })
    throw new WandEmptyResponseError()
  }

  logger.info('Wand generation successful')
  await recordWandUsage(result)

  return { kind: 'content', content: generatedContent }
}

export const generateWandForWorkflow = defineAuthorizedWorkspaceUseCase({
  operation: wandOperations.generateForWorkflow,
  resolveContext: async ({ input }: { input: GenerateWandInput & { workflowId: string } }) =>
    resolveActiveWorkspaceApplicationContext(await resolveWorkflowWorkspaceId(input.workflowId)),
  authorizationOptions: {},
  execute: executeWandGeneration,
})

/** Generates with no workflow to resolve (a table schema, an unhydrated editor) for a workspace member. */
export const generateWandInWorkspace = defineAuthorizedWorkspaceUseCase({
  operation: wandOperations.generateInWorkspace,
  resolveContext: ({ input }: { input: GenerateWandInput & { workspaceId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  execute: executeWandGeneration,
})
