import {
  EMBEDDING_PROVIDER_ALLOWLIST_IDS,
  type FallbackFactories,
  isEmbeddingProviderAllowed,
  KNOWLEDGE_EMBEDDINGS_CAPABILITY,
  wireFallback,
} from '@sim/deployment-config/env-capabilities'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { chunkArray } from '@sim/utils/helpers'
import { stripTrailingSlashes, truncate } from '@sim/utils/string'
import { getBYOKKey } from '@/lib/api-key/byok'
import { getRotatingApiKey } from '@/lib/core/config/api-keys'
import { getDefaultBedrockRegion } from '@/lib/core/config/aws'
import { env, envNumber } from '@/lib/core/config/env'
import {
  getAllowedModelProvidersFromEnv,
  isBedrockDeploymentCredentialsEnabled,
  isHosted,
} from '@/lib/core/config/env-flags'
import { isQuotaExhaustionBody } from '@/lib/core/errors/provider-quota'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  ProviderQuotaExhaustedError,
  recordProviderCooldown,
  waitForProviderAdmission,
} from '@/lib/core/rate-limiter/provider-admission'
import { ProviderCapacityDeferredError } from '@/lib/core/rate-limiter/provider-capacity-error'
import { validateAwsRegion } from '@/lib/core/security/input-validation'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import { getOllamaUrl, isOllamaReachable } from '@/lib/core/utils/urls'
import { EmbeddingAPIError } from '@/lib/embeddings/api-error'
import {
  DEFAULT_EMBEDDING_MODEL,
  type EmbeddingModelInfo,
  getEmbeddingModelInfo,
  hasApproximateTokenCount,
  ollamaEmbeddingModelName,
  resolveDimensions,
} from '@/lib/embeddings/catalog'
import {
  EmbeddingConfigurationError,
  EmbeddingProviderNotAllowedError,
} from '@/lib/embeddings/configuration-error'
import { getEmbeddingResponseDiagnostic } from '@/lib/embeddings/error-diagnostics'
import { resolveProviderKey } from '@/lib/embeddings/keys'
import { DEFAULT_OPENROUTER_EMBEDDING_MODEL } from '@/lib/embeddings/openrouter-models'
import { getAdapterFactory } from '@/lib/embeddings/providers'
import {
  createEmbeddingQuotaCircuitIdentity,
  type EmbeddingQuotaCircuitIdentity,
  isEmbeddingQuotaCircuitOpen,
  openEmbeddingQuotaCircuit,
} from '@/lib/embeddings/quota-circuit'
import { resolveEmbeddingRetryDelayMs } from '@/lib/embeddings/rate-limit'
import type {
  EmbeddingBatchCheckpoints,
  EmbeddingBatchResult,
  EmbeddingProviderAdapter,
  EmbeddingProviderKind,
  EmbeddingTaskType,
  EmbedOptions,
  EmbedResult,
  KeyedEmbeddingProvider,
  OpenRouterEmbedOptions,
} from '@/lib/embeddings/types'
import {
  attachRetryHeaders,
  isRetryableError,
  retryWithExponentialBackoff,
} from '@/lib/knowledge/documents/utils'
import { estimateTokenCount } from '@/lib/tokenization'
import {
  batchByTokenLimit,
  getAccurateTokenCount,
  truncateToTokenLimit,
} from '@/lib/tokenization/accurate'

const logger = createLogger('EmbeddingClient')

/**
 * Embedding requests issued concurrently within a single embed call.
 *
 * A provider's rate limit is per API key, so this multiplies with however many
 * documents are being processed at once. That document count is no longer a
 * single number: the processing queues admit
 * {@link env.KB_CONFIG_CONCURRENCY_LIMIT} interactive and
 * {@link env.KB_CONFIG_BACKFILL_CONCURRENCY_LIMIT} backfill runs *per tenant*,
 * bounded in aggregate by the Trigger.dev environment concurrency limit, and
 * each run reaches here. The product is held down instead by the durable
 * per-credential token bucket in `waitForProviderAdmission`, which every one of
 * those runs shares. This factor was previously read from the same variable as
 * the queue depth, so one knob set both and the product reached four figures of
 * in-flight requests against one key — enough to hold a provider at its limit
 * indefinitely, which no retry policy can absorb.
 *
 * The `bulk` parameter below is a different axis: it marks document indexing as
 * opposed to query-time embedding, and is true for an interactive upload too.
 */
const DEFAULT_CONCURRENT_BATCHES = 8
const MAX_ALLOWED_CONCURRENT_BATCHES = 16

/** Keeps one worker's fan-out inside a tested local memory/concurrency ceiling. */
export function clampEmbeddingConcurrency(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONCURRENT_BATCHES
  return Math.min(Math.max(Math.floor(value), 1), MAX_ALLOWED_CONCURRENT_BATCHES)
}

const configuredEmbeddingConcurrency = envNumber(
  env.KB_CONFIG_EMBEDDING_CONCURRENCY,
  DEFAULT_CONCURRENT_BATCHES
)
const MAX_CONCURRENT_BATCHES = clampEmbeddingConcurrency(configuredEmbeddingConcurrency)
if (configuredEmbeddingConcurrency !== MAX_CONCURRENT_BATCHES) {
  logger.warn('Clamped embedding batch concurrency to the worker safety range', {
    configured: configuredEmbeddingConcurrency,
    effective: MAX_CONCURRENT_BATCHES,
    maximum: MAX_ALLOWED_CONCURRENT_BATCHES,
  })
}
const EMBEDDING_REQUEST_TIMEOUT_MS = 60_000

/**
 * Tokens this client aims to put in one request. Not a provider limit — every
 * provider accepts at least this much, and OpenAI documents 300,000 — but the
 * batch size the knowledge-base indexing path has run on in production.
 *
 * Kept here rather than raised to each provider's maximum so a request stays
 * comfortably inside {@link EMBEDDING_REQUEST_TIMEOUT_MS}: a timed-out batch is
 * retried three times, so large batches make a slow provider expensive to fail
 * against. Raising this trades fewer round trips for costlier retries.
 */
const BATCH_TOKEN_TARGET = 8192

/**
 * Hard ceiling on one successful embedding response.
 *
 * Gemini's documented 100-item request cap at the catalog's largest 3,072
 * dimensions fits comfortably inside 16 MiB, including a conservative JSON
 * representation allowance. Larger OpenAI-style batches are split below from
 * their expected vector width, so the guard rejects malformed provider output
 * rather than valid catalog traffic.
 */
export const MAX_EMBEDDING_SUCCESS_RESPONSE_BYTES = 16 * 1024 * 1024

/** Bounds vectors retained across batches, aligned with the app's 100 MiB response ceiling. */
export const MAX_EMBEDDING_AGGREGATE_RESPONSE_BYTES = 100 * 1024 * 1024

/** Leaves room for the provider envelope, usage metadata, indices, and delimiters. */
const EMBEDDING_RESPONSE_ENVELOPE_RESERVE_BYTES = 64 * 1024

/**
 * JSON may render a finite double with more characters than its in-memory
 * representation. Thirty-two bytes per coordinate is deliberately conservative
 * for the number, comma, and surrounding array syntax.
 */
const EMBEDDING_RESPONSE_BYTES_PER_DIMENSION = 32
const EMBEDDING_RESPONSE_BYTES_PER_ITEM = 128

/** Retries after the initial attempt, per embedding request. */
export const EMBEDDING_MAX_RETRIES = 5

/** Ceiling on exponential backoff when the provider supplies no retry delay. */
export const EMBEDDING_MAX_RETRY_DELAY_MS = 30_000

/**
 * Longest a request can stay in the retry loop. An admitted provider-stated wait
 * is honored in full when it fits inside this deadline.
 */
export const EMBEDDING_RETRY_BUDGET_MS = EMBEDDING_MAX_RETRIES * EMBEDDING_MAX_RETRY_DELAY_MS

/**
 * How long a checkpointed indexing batch waits for the shared admission bucket
 * before the document yields its slot. Twenty concurrent documents fanning out
 * eight batches each can queue for a couple of minutes behind the configured
 * per-minute budget; yielding after a few seconds turned every such wait into a
 * full re-dispatch with a minute-or-more delay. A minute of idle waiting is far
 * cheaper than that round trip, and the per-request retry budget still bounds
 * the whole attempt. Interactive callers keep the full request budget.
 */
export const KNOWLEDGE_EMBEDDING_ADMISSION_WAIT_MS = 60_000

class EmbeddingResponseValidationError extends EmbeddingAPIError {
  constructor(message: string) {
    super(`Embedding API returned an invalid success response: ${message}`, 502)
    this.name = 'EmbeddingResponseValidationError'
  }
}

export class EmbeddingInputLimitError extends Error {
  constructor(model: string, maxInputTokens: number) {
    super(
      `A projected embedding input exceeds the ${maxInputTokens.toLocaleString()}-token limit for ${model}. Reduce the knowledge-base chunk size and retry.`
    )
    this.name = 'EmbeddingInputLimitError'
  }
}

export class EmbeddingOutputLimitError extends Error {
  constructor(itemCount: number, dimensions: number, estimatedBytes: number) {
    super(
      `Embedding output for ${itemCount} inputs at ${dimensions} dimensions is estimated at ${estimatedBytes} bytes, exceeding the safe aggregate limit of ${MAX_EMBEDDING_AGGREGATE_RESPONSE_BYTES} bytes`
    )
    this.name = 'EmbeddingOutputLimitError'
  }
}

export const EMBEDDING_QUOTA_EXHAUSTED_MESSAGE =
  'The embedding provider has exhausted its available quota. Add credit or replace the credential before retrying.'

export const BYOK_EMBEDDING_CREDENTIAL_REJECTION_MESSAGE =
  'The configured embedding API key was rejected. Update the key and retry this document.'

/**
 * A provider credential has no remaining credit. This remains transient across
 * providers so a configured fallback can run, but it is terminal for the
 * credential and for a Trigger task after every fallback is exhausted.
 */
export class EmbeddingQuotaExhaustedError extends EmbeddingAPIError {
  public readonly providerId: EmbeddingProviderKind

  /**
   * `isBYOK` must be passed when there is no provider response to read it from — an
   * already-open quota pause or an admission refusal — so a workspace key's exhaustion
   * is never reported as the platform's. Ollama takes no credential: its provider-level
   * `isBYOK` only marks its tokens non-billable, so it never attributes to a customer key.
   */
  constructor(
    providerId: EmbeddingProviderKind,
    cause?: unknown,
    isBYOK = cause instanceof EmbeddingAPIError && cause.isBYOK
  ) {
    const status = cause instanceof EmbeddingAPIError ? cause.status : 429
    super(
      `The ${providerId} embedding credential has exhausted its available quota. Add credit or replace the credential before retrying.`,
      status,
      isBYOK && providerId !== 'ollama'
    )
    this.name = 'EmbeddingQuotaExhaustedError'
    this.providerId = providerId
    this.quotaExhausted = true
    this.cause = cause
  }
}

/**
 * True only when the overall embedding operation failed because every provider
 * it attempted had exhausted credit. A mixed fallback failure must retain task
 * retries because another provider may merely be temporarily unavailable.
 */
export function isEmbeddingQuotaExhaustion(error: unknown): boolean {
  if (error instanceof ProviderQuotaExhaustedError) return true
  if (error instanceof EmbeddingAPIError) return error.quotaExhausted === true
  if (error instanceof AggregateError) {
    return error.errors.length > 0 && error.errors.every(isEmbeddingQuotaExhaustion)
  }
  return false
}

/**
 * True when the operation failed on quota and a customer-managed credential is among
 * the exhausted ones: adding credit to that key is what lets it run again, even when a
 * platform fallback behind it is exhausted too.
 */
export function isBYOKEmbeddingQuotaExhaustion(error: unknown): boolean {
  if (error instanceof AggregateError) {
    return isEmbeddingQuotaExhaustion(error) && error.errors.some(isBYOKEmbeddingQuotaExhaustion)
  }
  return error instanceof EmbeddingAPIError && error.isBYOK && error.quotaExhausted === true
}

/**
 * True when a customer-managed embedding credential was rejected outright.
 * These failures require a key or permission change; retrying the same request
 * cannot recover. Quota failures are classified separately even when a provider
 * reports them with HTTP 403.
 */
export function isBYOKEmbeddingCredentialRejection(error: unknown): error is EmbeddingAPIError {
  return (
    error instanceof EmbeddingAPIError &&
    error.isBYOK &&
    !error.quotaExhausted &&
    (error.status === 401 || error.status === 403)
  )
}

/** Reads a bounded provider body for internal diagnostics and quota classification. */
async function readEmbeddingErrorBody(response: Response, signal?: AbortSignal): Promise<string> {
  try {
    return await readResponseTextWithLimit(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'Embedding API error response',
      signal,
    })
  } catch {
    signal?.throwIfAborted()
    return ''
  }
}

/**
 * True when the provider's stated wait outlasts the entire retry budget.
 *
 * The retry layer honors a provider-stated wait in full only when it fits inside
 * the remaining operation deadline. A wait longer than the entire embedding
 * budget can therefore never be admitted.
 *
 * The error stays transient — it just is not worth retrying here — so refusing
 * the retry surfaces it immediately and the fallback chain, which classifies
 * separately via `shouldFallback`, reaches the next provider at once. Where no
 * fallback is configured the request fails either way; this only decides whether
 * it fails now or after the budget burns down for nothing.
 */
function statedWaitOutlastsBudget(error: unknown): boolean {
  return (
    error instanceof EmbeddingAPIError &&
    error.retryAfterMs !== undefined &&
    error.retryAfterMs > EMBEDDING_RETRY_BUDGET_MS
  )
}

/**
 * Whether another attempt against the *same* provider could succeed. Narrower
 * than {@link isTransientEmbeddingError}, which decides whether to fail over to a
 * different one: an exhausted balance rules out the key just used but says
 * nothing about the next in the chain.
 */
function isWorthRetrying(error: unknown): boolean {
  if (!isTransientEmbeddingError(error)) return false
  if (error instanceof EmbeddingResponseValidationError) return false
  if (error instanceof EmbeddingAPIError && error.quotaExhausted) return false
  return !statedWaitOutlastsBudget(error)
}

export function isTransientEmbeddingError(error: unknown): boolean {
  if (error instanceof EmbeddingAPIError) {
    if (error.quotaExhausted) return true
    return error.status === 408 || error.status === 429 || error.status >= 500
  }
  if (error instanceof Error && error.name === 'AbortError') return true
  return isRetryableError(error)
}

/** A provider as the batch pipeline sees it: the vector width belongs to the whole call. */
interface EmbeddingBatchProvider {
  adapter: EmbeddingProviderAdapter
  providerId: EmbeddingProviderKind
  quotaCircuitIdentity: EmbeddingQuotaCircuitIdentity
  /** Model name as sent to the provider (an Azure deployment name when Azure is active). */
  modelName: string
  isBYOK: boolean
}

interface ResolvedProvider extends EmbeddingBatchProvider {
  info: EmbeddingModelInfo
  /** Dimensionality the request will produce, for reporting and billing. */
  dimensions: number
}

/** A provider that authenticates with one API key and takes the catalog model name as is. */
function resolveKeyedProvider(
  providerId: KeyedEmbeddingProvider | 'openrouter',
  model: string,
  info: EmbeddingModelInfo,
  dimensions: number,
  apiKey: string,
  isBYOK: boolean
): ResolvedProvider {
  return {
    adapter: getAdapterFactory(providerId)({
      modelName: model,
      apiKey,
      nativeDimensions: info.nativeDimensions,
    }),
    info,
    providerId,
    quotaCircuitIdentity: createEmbeddingQuotaCircuitIdentity(providerId, apiKey),
    modelName: model,
    dimensions,
    isBYOK,
  }
}

/**
 * Refuses an embedding provider `ALLOWED_MODEL_PROVIDERS` leaves out, before any key is read or
 * request sent. `BLACKLISTED_PROVIDERS` does not apply here: it has only ever hidden chat
 * providers, and applying it now would stop embeddings on a deployment that blacklists the
 * provider its knowledge bases embed with.
 */
export function assertEmbeddingProviderAllowed(provider: EmbeddingProviderKind): void {
  if (isEmbeddingProviderAllowed(provider, getAllowedModelProvidersFromEnv())) return
  throw new EmbeddingProviderNotAllowedError(provider, EMBEDDING_PROVIDER_ALLOWLIST_IDS[provider])
}

/** Whether the deployment configures an Azure OpenAI override for OpenAI embedding models. */
function isAzureEmbeddingConfigured(): boolean {
  return Boolean(
    env.AZURE_OPENAI_API_KEY && env.AZURE_OPENAI_ENDPOINT && env.AZURE_OPENAI_API_VERSION
  )
}

/**
 * Azure OpenAI takes over for OpenAI models when fully configured and allowed, but only
 * when the caller has not supplied its own key. A user-pasted OpenAI key must
 * always go to OpenAI.
 */
function resolveAzureProvider(
  model: string,
  info: EmbeddingModelInfo,
  dimensions: number
): ResolvedProvider | null {
  if (info.provider !== 'openai') return null
  if (!isEmbeddingProviderAllowed('azure-openai', getAllowedModelProvidersFromEnv())) return null
  const apiKey = env.AZURE_OPENAI_API_KEY
  const endpoint = env.AZURE_OPENAI_ENDPOINT
  const apiVersion = env.AZURE_OPENAI_API_VERSION
  if (!apiKey || !endpoint || !apiVersion) return null
  /**
   * Azure deployment names default to the embedding model name when
   * `KB_OPENAI_MODEL_NAME` is unset — this matches the pre-existing
   * convention where deployments are named after the model they host.
   */
  const deployment = env.KB_OPENAI_MODEL_NAME || model
  return {
    adapter: getAdapterFactory('azure-openai')({
      modelName: deployment,
      apiKey,
      nativeDimensions: info.nativeDimensions,
      endpoint,
      apiVersion,
    }),
    info,
    providerId: 'azure-openai',
    quotaCircuitIdentity: createEmbeddingQuotaCircuitIdentity('azure-openai', apiKey),
    modelName: deployment,
    dimensions,
    isBYOK: false,
  }
}

/**
 * Bedrock signs with AWS credentials in an AWS Region. A caller's access keys
 * sign as the caller, a BYOK credential; without them the request signs with
 * the deployment's own AWS credentials, which only a self-hosted deployment that
 * sets `BEDROCK_USE_DEPLOYMENT_CREDENTIALS` lends out (on hosted Sim they are
 * Sim's), knowledge-base embeddings included. Those are the operator's, like the
 * Azure OpenAI override or a self-hosted OpenAI key: a rejection reads as a
 * deployment problem rather than a customer key to replace, and the tokens are
 * recorded as usage, which is charged only where the operator enables billing.
 */
function resolveBedrockProvider(
  model: string,
  info: EmbeddingModelInfo,
  dimensions: number,
  options: Omit<EmbedOptions, 'projectInputs'>
): ResolvedProvider {
  const accessKeys = options.bedrockAccessKeys
  if (!accessKeys && !isBedrockDeploymentCredentialsEnabled) {
    throw new EmbeddingConfigurationError()
  }
  const region = options.bedrockRegion || getDefaultBedrockRegion()
  /** The SDK puts the Region into the endpoint hostname, so it is validated first. */
  const regionValidation = validateAwsRegion(region, 'bedrockRegion')
  if (!regionValidation.isValid) {
    throw new Error(`Invalid Bedrock region: ${regionValidation.error}`)
  }
  const credentialIdentity = accessKeys
    ? `${region}:${accessKeys.accessKeyId}:${accessKeys.secretAccessKey}`
    : `${region}:deployment`
  return {
    adapter: getAdapterFactory('bedrock')({
      modelName: model,
      nativeDimensions: info.nativeDimensions,
      region,
      accessKeys,
    }),
    info,
    providerId: 'bedrock',
    quotaCircuitIdentity: createEmbeddingQuotaCircuitIdentity('bedrock', credentialIdentity),
    modelName: model,
    dimensions,
    isBYOK: Boolean(accessKeys),
  }
}

async function resolveProvider(
  model: string,
  options: Omit<EmbedOptions, 'projectInputs'>
): Promise<ResolvedProvider> {
  const info = getEmbeddingModelInfo(model)
  const dimensions = resolveDimensions(info, options.dimensions)

  if (options.transport === 'openrouter') {
    assertEmbeddingProviderAllowed('openrouter')
    if (info.provider !== 'openai') {
      throw new Error(`OpenRouter transport does not support catalog provider: ${info.provider}`)
    }
    if (!options.apiKey) {
      throw new EmbeddingConfigurationError()
    }
    return resolveKeyedProvider('openrouter', model, info, dimensions, options.apiKey, true)
  }

  /**
   * Ollama runs on the deployment's own server and takes no credential, so it
   * resolves before every key-bearing path and ignores a caller-supplied key
   * rather than pretending one applies.
   *
   * A self-hosted deployment may leave `OLLAMA_URL` unset and be served by the
   * loopback default, exactly as the chat provider is; only hosted Sim, which
   * runs no Ollama, has to be pointed at one. Requiring the variable everywhere
   * would have made this stricter than the selector that offers the models.
   */
  if (info.provider === 'ollama') {
    assertEmbeddingProviderAllowed('ollama')
    if (!isOllamaReachable()) {
      throw new EmbeddingConfigurationError()
    }
    const baseUrl = stripTrailingSlashes(getOllamaUrl())
    const modelName = ollamaEmbeddingModelName(model)
    return {
      adapter: getAdapterFactory('ollama')({
        modelName,
        baseUrl,
        nativeDimensions: info.nativeDimensions,
      }),
      info,
      providerId: 'ollama',
      /** No credential exists, so the circuit is keyed by the server it protects. */
      quotaCircuitIdentity: createEmbeddingQuotaCircuitIdentity('ollama', baseUrl),
      modelName,
      dimensions,
      /** Local inference costs Sim nothing, so none of its tokens are billable. */
      isBYOK: true,
    }
  }

  if (info.provider === 'bedrock') {
    assertEmbeddingProviderAllowed('bedrock')
    return resolveBedrockProvider(model, info, dimensions, options)
  }

  if (!options.apiKey) {
    const azure = resolveAzureProvider(model, info, dimensions)
    if (azure) return azure
  }

  assertEmbeddingProviderAllowed(info.provider)
  const { apiKey, isBYOK } = options.apiKey
    ? { apiKey: options.apiKey, isBYOK: true }
    : await resolveProviderKey(info.provider, options.workspaceId)

  return resolveKeyedProvider(info.provider, model, info, dimensions, apiKey, isBYOK)
}

function validateEmbeddingBatch(
  value: unknown,
  expectedCount: number,
  expectedDimensions: number | undefined
): { embeddings: number[][]; dimensions: number } {
  if (!Array.isArray(value)) {
    throw new EmbeddingResponseValidationError('the vector payload is not an array')
  }
  if (value.length !== expectedCount) {
    throw new EmbeddingResponseValidationError(
      `returned ${value.length} embeddings for ${expectedCount} inputs`
    )
  }

  let resolvedDimensions = expectedDimensions
  for (let index = 0; index < value.length; index++) {
    const vector = value[index]
    if (!Array.isArray(vector) || vector.length === 0) {
      throw new EmbeddingResponseValidationError(`vector ${index} is empty or not an array`)
    }
    if (
      vector.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate))
    ) {
      throw new EmbeddingResponseValidationError(
        `vector ${index} contains a non-numeric or non-finite coordinate`
      )
    }

    resolvedDimensions ??= vector.length
    if (vector.length !== resolvedDimensions) {
      const qualifier = expectedDimensions === undefined ? 'inconsistent' : 'unexpected'
      throw new EmbeddingResponseValidationError(
        `vector ${index} has ${vector.length} ${qualifier} dimensions; expected ${resolvedDimensions}`
      )
    }
  }

  if (resolvedDimensions === undefined) {
    throw new EmbeddingResponseValidationError('the response did not contain any vectors')
  }
  return { embeddings: value as number[][], dimensions: resolvedDimensions }
}

/** Deployment-managed key rotations share one operating budget and provider pause. */
function embeddingAdmissionIdentity(
  provider: Pick<EmbeddingBatchProvider, 'providerId' | 'quotaCircuitIdentity' | 'isBYOK'>
): EmbeddingQuotaCircuitIdentity {
  return provider.isBYOK
    ? provider.quotaCircuitIdentity
    : { providerId: provider.providerId, credentialFingerprint: `hosted:${provider.providerId}` }
}

interface EmbeddingRequestOptions {
  tokenizerProvider: string
  taskType: EmbeddingTaskType
  /**
   * The caller's explicit reduction, or undefined when none was requested. Kept
   * distinct from the expected width because a model without Matryoshka
   * support rejects the parameter outright — sending it populated with the
   * native size is a 400, not a no-op.
   */
  requestedDimensions: number | undefined
  /** Undefined only while the first response of an uncatalogued model reveals its width. */
  expectedDimensions: number | undefined
  signal?: AbortSignal
  /** Bulk indexing waits briefly and is capped below the credential budget; everything else has a person waiting on it. */
  bulk: boolean
}

/**
 * `inputs` are already projected and batched by the embedding orchestrator.
 *
 * A credential paused for exhausted quota is refused by `waitForProviderAdmission`,
 * which checks the same pause before each reservation and again atomically with it.
 */
async function callEmbeddingAPI(
  inputs: string[],
  provider: EmbeddingBatchProvider,
  {
    tokenizerProvider,
    taskType,
    requestedDimensions,
    expectedDimensions,
    signal,
    bulk,
  }: EmbeddingRequestOptions
): Promise<{ embeddings: number[][]; totalTokens: number; dimensions: number }> {
  const { adapter, providerId, modelName, isBYOK } = provider
  const admissionWaitMs = bulk ? KNOWLEDGE_EMBEDDING_ADMISSION_WAIT_MS : EMBEDDING_RETRY_BUDGET_MS
  const admissionIdentity = embeddingAdmissionIdentity(provider)
  const operatorOwned = providerId === 'ollama' || providerId === 'azure-openai'
  // egress-direct: Ollama and the Azure OpenAI override are the operator's own deployments
  const requestFetch = operatorOwned ? fetch : outboundFetch
  return retryWithExponentialBackoff(
    async (operationSignal, deadlineAt) => {
      try {
        await waitForProviderAdmission({
          ...admissionIdentity,
          operation: 'embedding',
          inputTokens: inputs.reduce(
            (sum, text) => sum + estimateTokenCount(text, tokenizerProvider).count,
            0
          ),
          requestCost: adapter.callPerInput ? inputs.length : 1,
          signal: operationSignal,
          maxWaitMs: Math.min(admissionWaitMs, Math.max(0, deadlineAt - Date.now())),
          bulk,
        })
      } catch (error) {
        if (error instanceof ProviderQuotaExhaustedError)
          throw new EmbeddingQuotaExhaustedError(providerId, error, isBYOK)
        throw error
      }

      const request = adapter.buildRequest({
        inputs,
        taskType,
        dimensions: requestedDimensions,
      })

      operationSignal?.throwIfAborted()
      const controller = new AbortController()
      const onAbort = () => controller.abort(operationSignal?.reason)
      operationSignal?.addEventListener('abort', onAbort, { once: true })
      if (operationSignal?.aborted) onAbort()
      const timeout = setTimeout(() => controller.abort(), EMBEDDING_REQUEST_TIMEOUT_MS)

      try {
        const response = adapter.send
          ? await adapter.send(request, controller.signal)
          : await requestFetch(request.apiUrl, {
              method: 'POST',
              headers: request.headers,
              body: JSON.stringify(request.body),
              signal: controller.signal,
            })

        if (!response.ok) {
          const classificationBody = await readEmbeddingErrorBody(response, controller.signal)
          logger.warn('Embedding provider request failed', {
            providerId,
            modelName: truncate(modelName, 256),
            status: response.status,
            ...getEmbeddingResponseDiagnostic(response.headers, classificationBody),
          })
          const error = new EmbeddingAPIError(
            `Embedding API failed: ${response.status}`,
            response.status,
            isBYOK
          )
          error.quotaExhausted =
            isQuotaExhaustionBody(classificationBody) ||
            (providerId === 'openrouter' && response.status === 402)

          if (error.quotaExhausted) {
            await openEmbeddingQuotaCircuit(admissionIdentity)
            throw new EmbeddingQuotaExhaustedError(providerId, error)
          }

          /**
           * Carry the provider's own answer to "when may I retry" onto the error,
           * the way `fetchWithRetry` does for connectors. Without it the retry
           * loop had nothing but blind exponential backoff and would exhaust every
           * attempt inside a rate-limit window that had not yet reopened.
           *
           * The headers travel non-enumerably so the retry condition can re-read
           * them without the bag reaching a log line.
           */
          attachRetryHeaders(error, response.headers)
          const waitMs = resolveEmbeddingRetryDelayMs(response.headers)
          if (waitMs !== null) {
            error.retryAfterMs = waitMs
          }

          if (response.status === 429) {
            await recordProviderCooldown(
              { ...admissionIdentity, operation: 'embedding' },
              waitMs ?? 1000
            )
          }
          throw error
        }

        const json = await readResponseJsonWithLimit(response, {
          maxBytes: MAX_EMBEDDING_SUCCESS_RESPONSE_BYTES,
          label: 'Embedding API success response',
          signal: controller.signal,
        })
        let parsedEmbeddings: unknown
        try {
          parsedEmbeddings = request.parse(json)
        } catch {
          throw new EmbeddingResponseValidationError('the vector payload could not be parsed')
        }
        const { embeddings, dimensions } = validateEmbeddingBatch(
          parsedEmbeddings,
          inputs.length,
          expectedDimensions
        )
        /**
         * Fallback for a response that carries no usage block. Estimated with the
         * provider's own tokenizer, which is approximate for every non-OpenAI
         * model — see {@link hasApproximateTokenCount}.
         */
        const totalTokens =
          request.parseTokens?.(json) ??
          inputs.reduce((sum, text) => sum + estimateTokenCount(text, tokenizerProvider).count, 0)

        return { embeddings, totalTokens, dimensions }
      } finally {
        clearTimeout(timeout)
        operationSignal?.removeEventListener('abort', onAbort)
      }
    },
    {
      /**
       * Sized against a rate-limit window rather than a transient blip. The
       * provider states its reset in tens of seconds, and the loop honors that
       * wait when it fits inside the operation budget.
       *
       * Bounded so a fully saturated provider cannot outlive the task: five
       * attempts at the ceiling is well inside `KB_CONFIG_MAX_DURATION`, and
       * batches wait concurrently rather than one after another.
       */
      maxRetries: EMBEDDING_MAX_RETRIES,
      initialDelayMs: 1000,
      maxDelayMs: EMBEDDING_MAX_RETRY_DELAY_MS,
      retryBudgetMs: EMBEDDING_RETRY_BUDGET_MS,
      retryCondition: (error) => !signal?.aborted && isWorthRetrying(error),
      signal,
    }
  ).catch((error: unknown) => {
    signal?.throwIfAborted()
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new ProviderCapacityDeferredError('provider_timeout', {
        providerId,
        retryAfterMs: 60_000,
        cause: error,
      })
    }
    throw error
  })
}

interface EmbeddingInputLimits {
  maxInputTokens: number
  maxTokensPerRequest?: number
  tokenizerProvider: string
  approximateTokenCount: boolean
}

function prepareEmbeddingInputs(
  texts: string[],
  model: string,
  limits: EmbeddingInputLimits,
  projectInputs: EmbedOptions['projectInputs'],
  inputOverflow: EmbedOptions['inputOverflow'] = 'truncate'
): string[] {
  /**
   * Projected before batching, not after. The projector rewrites resolved-secret
   * plaintext to placeholders, which changes length, and `batchByTokenLimit`
   * measures and truncates whatever it is handed. Batching the pre-projection
   * text would size against a different string than the one actually sent: a
   * lengthening projection then exceeds the model's ceiling and the provider
   * rejects it, and a shortening one discards content that would have fit.
   *
   * Doing it here also keeps projection to exactly once per call, so no retry
   * can re-project already-projected content.
   */
  const modelInputs = projectInputs ? projectInputs(texts) : texts

  /**
   * Each input is held to the model's own per-input ceiling, exactly as declared.
   * One shared constant sent oversized input to models with a lower limit and
   * discarded content models with a higher one accept; discounting the ceiling
   * to absorb tokenizer error would reintroduce the second harm.
   *
   * Truncation happens here rather than inside `batchByTokenLimit` so it occurs
   * once, against the right limit, and is always warned about: a shortened
   * embedding input is otherwise indistinguishable from a good one, both to the
   * caller and in the vector it produces.
   */
  const ceiling = limits.maxInputTokens
  const boundedInputs = modelInputs.map((text) => {
    let tokenCount = estimateTokenCount(text, limits.tokenizerProvider).count
    if (inputOverflow === 'reject') {
      const tokenizerCount = getAccurateTokenCount(text, model)
      tokenCount = limits.approximateTokenCount
        ? Math.max(tokenCount, tokenizerCount)
        : tokenizerCount
    }
    if (tokenCount <= ceiling) return text
    if (inputOverflow === 'reject') throw new EmbeddingInputLimitError(model, ceiling)
    logger.warn('Embedding input exceeds the model token limit and will be truncated', {
      model,
      maxInputTokens: ceiling,
      chars: text.length,
      approximateTokenCount: limits.approximateTokenCount,
    })
    return truncateToTokenLimit(text, ceiling, model)
  })

  return boundedInputs
}

/** Stops admitting new work on failure and drains admitted batches before handing off ownership. */
async function mapEmbeddingBatches<T, R>(
  batches: readonly T[],
  mapper: (batch: T, index: number) => Promise<R>
): Promise<R[]> {
  const failures: unknown[] = []
  const results = await mapWithConcurrency(
    batches,
    MAX_CONCURRENT_BATCHES,
    async (batch, index) => {
      if (failures.length > 0) return undefined
      try {
        return { value: await mapper(batch, index) }
      } catch (error) {
        failures.push(error)
        return undefined
      }
    }
  )
  if (failures.length > 0) {
    /** A slower terminal response must not disappear behind another batch's earlier throttle. */
    const terminalFailure =
      failures.find((error) => error instanceof Error && error.name === 'AbortError') ??
      failures.find(
        (error) => error instanceof EmbeddingAPIError && !isTransientEmbeddingError(error)
      )
    if (terminalFailure) throw terminalFailure
    if (failures.length === 1) throw failures[0]
    // Still an AggregateError so the quota predicates read every credential's failure.
    throw new AggregateError(
      failures,
      failures.every(isEmbeddingQuotaExhaustion)
        ? EMBEDDING_QUOTA_EXHAUSTED_MESSAGE
        : 'Embedding batches could not complete'
    )
  }
  return results.map((result) => result!.value)
}

/**
 * The providers one embed call may use. A chain of one has no fallback; a
 * longer one comes from {@link resolveKnowledgeFallback}, every provider in it
 * serving the same model at the same width.
 */
interface EmbeddingProviderChain {
  /** In preference order; the first reports the result's metadata when no batch ran. */
  readonly providers: readonly EmbeddingBatchProvider[]
  /** Runs one batch, moving down the providers only when the chain has a fallback. */
  execute<T>(operation: (provider: EmbeddingBatchProvider) => Promise<T>): Promise<T>
}

function singleProviderChain(provider: EmbeddingBatchProvider): EmbeddingProviderChain {
  return { providers: [provider], execute: (operation) => operation(provider) }
}

/** Everything about one embed call that is the same whichever provider serves a batch. */
interface EmbeddingBatchPlan {
  model: string
  limits: EmbeddingInputLimits
  pricingId: string
  taskType: EmbeddingTaskType
  /** See {@link EmbeddingRequestOptions.requestedDimensions}. */
  requestedDimensions: number | undefined
  /** Undefined for an uncatalogued model, whose first response sets the width for the rest. */
  dimensions: number | undefined
  projectInputs: EmbedOptions['projectInputs']
  inputOverflow?: EmbedOptions['inputOverflow']
  signal?: AbortSignal
  checkpoints?: EmbeddingBatchCheckpoints
}

type ProviderBatchResult = EmbeddingBatchResult & { provider: EmbeddingBatchProvider }

/** Checkpoints mark the bulk indexing path; every other caller is interactive. */
async function callCheckpointedEmbeddingBatch(
  batch: string[],
  batchIndex: number,
  inputHash: string,
  provider: EmbeddingBatchProvider,
  plan: EmbeddingBatchPlan,
  dimensions: number
): Promise<EmbeddingBatchResult> {
  const { taskType, requestedDimensions, signal, checkpoints } = plan
  signal?.throwIfAborted()
  const identity = checkpoints
    ? {
        key: sha256Hex(
          JSON.stringify({
            version: 1,
            inputHash,
            batchIndex,
            batchHash: sha256Hex(JSON.stringify(batch)),
            ...embeddingAdmissionIdentity(provider),
            modelName: provider.modelName,
            endpoint: provider.adapter.buildRequest({
              inputs: [],
              taskType,
              dimensions: requestedDimensions,
            }).apiUrl,
            dimensions,
            requestedDimensions,
            taskType,
            isBYOK: provider.isBYOK,
          })
        ),
        itemCount: batch.length,
        dimensions,
      }
    : undefined
  if (checkpoints && identity) {
    const cached = await checkpoints.load(identity, signal)
    signal?.throwIfAborted()
    if (cached) return cached
    checkpoints.beforeRequest()
  }
  const result = await callEmbeddingAPI(batch, provider, {
    tokenizerProvider: plan.limits.tokenizerProvider,
    taskType,
    requestedDimensions,
    expectedDimensions: dimensions,
    signal,
    bulk: checkpoints !== undefined,
  })
  if (checkpoints && identity) await checkpoints.save(identity, result, signal)
  return result
}

/**
 * The one batch pipeline behind every embed entry point: project and bound the
 * inputs, batch them to the tightest item cap in the chain, run the batches with
 * bounded concurrency (each through the chain's fallback, when it has one), and
 * bill each batch by the provider that served it.
 */
async function embedBatches(
  texts: string[],
  chain: EmbeddingProviderChain,
  plan: EmbeddingBatchPlan
): Promise<EmbedResult> {
  const { model, limits, signal, checkpoints } = plan
  const boundedInputs = prepareEmbeddingInputs(
    texts,
    model,
    limits,
    plan.projectInputs,
    plan.inputOverflow
  )
  signal?.throwIfAborted()

  const probeResults: ProviderBatchResult[] = []
  let dimensions = plan.dimensions
  if (dimensions === undefined) {
    const firstInput = boundedInputs[0]
    if (firstInput === undefined) {
      throw new EmbeddingResponseValidationError('the response did not contain any vectors')
    }
    const probe = await chain.execute(async (provider) => ({
      ...(await callEmbeddingAPI([firstInput], provider, {
        tokenizerProvider: limits.tokenizerProvider,
        taskType: plan.taskType,
        requestedDimensions: plan.requestedDimensions,
        expectedDimensions: undefined,
        signal,
        bulk: false,
      })),
      provider,
    }))
    probeResults.push(probe)
    dimensions = probe.dimensions
  }
  const width = dimensions
  assertEmbeddingAggregateResponseWithinLimit(boundedInputs.length, width)

  const itemLimits = chain.providers.flatMap((provider) =>
    provider.adapter.maxItemsPerRequest ? [provider.adapter.maxItemsPerRequest] : []
  )
  const batches = createEmbeddingBatches(
    boundedInputs.slice(probeResults.length),
    model,
    limits,
    itemLimits.length > 0 ? Math.min(...itemLimits) : undefined,
    width
  )
  const inputHash = checkpoints ? sha256Hex(JSON.stringify(boundedInputs)) : ''
  // Behind a fallback one batch failure spans several providers, so none is named.
  const logProviderId = chain.providers.length === 1 ? chain.providers[0].providerId : undefined
  const batchResults = await mapEmbeddingBatches(batches, async (batch, i) => {
    try {
      signal?.throwIfAborted()
      return await chain.execute(async (provider) => ({
        ...(await callCheckpointedEmbeddingBatch(batch, i, inputHash, provider, plan, width)),
        provider,
      }))
    } catch (error) {
      const message = `Failed to generate embeddings for batch ${i + 1}/${batches.length}:`
      if (isEmbeddingQuotaExhaustion(error)) {
        logger.warn(message, { providerId: logProviderId, quotaExhausted: true })
      } else if (isBYOKEmbeddingCredentialRejection(error)) {
        logger.warn(message, {
          providerId: logProviderId,
          outcome: 'customer_configuration',
          status: error.status,
        })
      } else {
        logger.error(message, error)
      }
      throw error
    }
  })

  const results = [...probeResults, ...batchResults]
  const { embeddings, totalTokens } = combineEmbeddingBatches(results)
  // With no batch to report on, the first provider in the chain speaks for the call.
  const reportingProviders =
    results.length > 0 ? results.map((result) => result.provider) : [chain.providers[0]]
  const modelNames = new Set(reportingProviders.map((provider) => provider.modelName))

  return {
    embeddings,
    totalTokens,
    billableTokens: results.reduce(
      (sum, result) => sum + (result.provider.isBYOK ? 0 : result.totalTokens),
      0
    ),
    isBYOK: reportingProviders.every((provider) => provider.isBYOK),
    modelName: modelNames.size > 1 ? model : reportingProviders[0].modelName,
    pricingId: plan.pricingId,
    dimensions: width,
  }
}

function createEmbeddingBatches(
  boundedInputs: string[],
  model: string,
  limits: Pick<EmbeddingInputLimits, 'maxInputTokens' | 'maxTokensPerRequest'>,
  itemLimit: number | undefined,
  dimensions: number | undefined
): string[][] {
  const ceiling = limits.maxInputTokens

  /**
   * How many tokens may share one request — a different limit from the per-input
   * ceiling above, and the one that decides how many inputs go in a batch.
   *
   * Three bounds compose here:
   *
   * 1. {@link BATCH_TOKEN_TARGET} is what we actually aim for — an operational
   *    choice, not a provider limit (see its declaration for the reasoning).
   * 2. A provider's documented summed-token cap, when it publishes one, is a
   *    hard ceiling the target can never exceed.
   * 3. The per-input ceiling is a floor. A budget below it would make
   *    `batchByTokenLimit` truncate inputs the provider would have accepted —
   *    Cohere takes 128k tokens in one text, far above the target.
   */
  const requestBudget = Math.max(
    Math.min(limits.maxTokensPerRequest ?? BATCH_TOKEN_TARGET, BATCH_TOKEN_TARGET),
    ceiling
  )

  const tokenBatches = batchByTokenLimit(boundedInputs, requestBudget, model)
  const responseItemLimit = dimensions
    ? Math.max(
        1,
        Math.floor(
          (MAX_EMBEDDING_SUCCESS_RESPONSE_BYTES - EMBEDDING_RESPONSE_ENVELOPE_RESERVE_BYTES) /
            (dimensions * EMBEDDING_RESPONSE_BYTES_PER_DIMENSION +
              EMBEDDING_RESPONSE_BYTES_PER_ITEM)
        )
      )
    : undefined
  const effectiveItemLimit =
    itemLimit && responseItemLimit
      ? Math.min(itemLimit, responseItemLimit)
      : (itemLimit ?? responseItemLimit)

  return effectiveItemLimit
    ? tokenBatches.flatMap((batch) => chunkArray(batch, effectiveItemLimit))
    : tokenBatches
}

function assertEmbeddingAggregateResponseWithinLimit(itemCount: number, dimensions: number): void {
  if (itemCount <= getEmbeddingAggregateItemLimit(dimensions)) return

  const estimatedBytes =
    EMBEDDING_RESPONSE_ENVELOPE_RESERVE_BYTES +
    itemCount *
      (dimensions * EMBEDDING_RESPONSE_BYTES_PER_DIMENSION + EMBEDDING_RESPONSE_BYTES_PER_ITEM)
  throw new EmbeddingOutputLimitError(itemCount, dimensions, estimatedBytes)
}

export function getEmbeddingAggregateItemLimit(dimensions: number): number {
  if (!Number.isInteger(dimensions) || dimensions <= 0) {
    throw new Error('Embedding dimensions must be a positive integer')
  }
  return Math.floor(
    (MAX_EMBEDDING_AGGREGATE_RESPONSE_BYTES - EMBEDDING_RESPONSE_ENVELOPE_RESERVE_BYTES) /
      (dimensions * EMBEDDING_RESPONSE_BYTES_PER_DIMENSION + EMBEDDING_RESPONSE_BYTES_PER_ITEM)
  )
}

function combineEmbeddingBatches(batchResults: readonly EmbeddingBatchResult[]): {
  embeddings: number[][]
  totalTokens: number
} {
  const embeddings: number[][] = []
  let totalTokens = 0
  let dimensions: number | undefined
  for (const batch of batchResults) {
    dimensions ??= batch.dimensions
    if (batch.dimensions !== dimensions) {
      throw new EmbeddingResponseValidationError(
        `concurrent batches returned inconsistent dimensions (${dimensions} and ${batch.dimensions})`
      )
    }
    for (const vector of batch.embeddings) {
      embeddings.push(vector)
    }
    totalTokens += batch.totalTokens
  }
  return { embeddings, totalTokens }
}

type KnowledgeEmbedOptions = Omit<EmbedOptions, 'apiKey' | 'transport'>
type KnowledgeProviderOptions = Omit<KnowledgeEmbedOptions, 'projectInputs'>

/** The batch plan for a catalog model, whichever provider or chain serves it. */
function catalogBatchPlan(
  model: string,
  info: EmbeddingModelInfo,
  dimensions: number,
  options: KnowledgeEmbedOptions
): EmbeddingBatchPlan {
  return {
    model,
    limits: {
      maxInputTokens: info.maxInputTokens,
      maxTokensPerRequest: info.maxTokensPerRequest,
      tokenizerProvider: info.tokenizerProvider,
      approximateTokenCount: hasApproximateTokenCount(info),
    },
    pricingId: info.pricingId,
    taskType: options.taskType ?? 'document',
    requestedDimensions: options.dimensions,
    dimensions,
    projectInputs: options.projectInputs,
    inputOverflow: options.inputOverflow,
    signal: options.signal,
    checkpoints: options.checkpoints,
  }
}

/**
 * Generates embeddings for a batch of texts with token-aware batching,
 * per-provider item caps, bounded concurrency, and retry on transient failures.
 */
export async function embed(texts: string[], options: EmbedOptions): Promise<EmbedResult> {
  options.signal?.throwIfAborted()
  const model = options.model ?? DEFAULT_EMBEDDING_MODEL
  const provider = await resolveProvider(model, options)
  return embedBatches(
    texts,
    singleProviderChain(provider),
    catalogBatchPlan(model, provider.info, provider.dimensions, options)
  )
}

/** Generates embeddings for any model returned by OpenRouter's embedding catalog. */
export async function embedOpenRouter(
  texts: string[],
  options: OpenRouterEmbedOptions
): Promise<EmbedResult> {
  if (texts.length === 0) throw new Error('At least one embedding input is required')
  assertEmbeddingProviderAllowed('openrouter')
  if (!options.apiKey) throw new Error('OpenRouter API key is required')
  if (!Number.isInteger(options.maxInputTokens) || options.maxInputTokens <= 0) {
    throw new Error('OpenRouter max input tokens must be a positive integer')
  }

  const model = options.model ?? DEFAULT_OPENROUTER_EMBEDDING_MODEL
  const provider: EmbeddingBatchProvider = {
    adapter: getAdapterFactory('openrouter')({
      modelName: model,
      apiKey: options.apiKey,
      nativeDimensions: options.dimensions ?? 0,
    }),
    providerId: 'openrouter',
    quotaCircuitIdentity: createEmbeddingQuotaCircuitIdentity('openrouter', options.apiKey),
    modelName: model,
    isBYOK: true,
  }
  return embedBatches(texts, singleProviderChain(provider), {
    model,
    limits: {
      maxInputTokens: options.maxInputTokens,
      tokenizerProvider: 'openrouter',
      approximateTokenCount: true,
    },
    pricingId: model,
    taskType: 'document',
    requestedDimensions: options.dimensions,
    dimensions: options.dimensions,
    projectInputs: options.projectInputs,
    signal: options.signal,
  })
}

function resolveEnvironmentOpenAIKey(): string {
  if (env.OPENAI_API_KEY) return env.OPENAI_API_KEY
  return getRotatingApiKey('openai')
}

/**
 * The providers that can embed knowledge with `model` on this deployment: its catalog provider,
 * and for an OpenAI model the Azure OpenAI override when it is configured and, off hosted Sim
 * with `OPENROUTER_API_KEY` set, the OpenRouter fallback chain. Knowledge-base creation asks it whether
 * `ALLOWED_MODEL_PROVIDERS` leaves the model any route.
 */
export function knowledgeEmbeddingProviders(
  model: string,
  hosted: boolean
): EmbeddingProviderKind[] {
  const { provider } = getEmbeddingModelInfo(model)
  if (provider !== 'openai') return [provider]
  return [
    'openai',
    ...(isAzureEmbeddingConfigured() ? (['azure-openai'] as const) : []),
    ...(!hosted && env.OPENROUTER_API_KEY ? (['openrouter'] as const) : []),
  ]
}

async function resolveKnowledgeFallback(options: KnowledgeProviderOptions, hosted: boolean) {
  const model = options.model ?? DEFAULT_EMBEDDING_MODEL
  if (!knowledgeEmbeddingProviders(model, hosted).includes('openrouter')) return null
  const info = getEmbeddingModelInfo(model)
  const dimensions = resolveDimensions(info, options.dimensions)
  /** A workspace's OpenAI key is never read when `ALLOWED_MODEL_PROVIDERS` leaves OpenAI out. */
  const workspaceKey =
    options.workspaceId && isEmbeddingProviderAllowed('openai', getAllowedModelProvidersFromEnv())
      ? await getBYOKKey(options.workspaceId, 'openai')
      : null
  const capabilityValues = {
    ...env,
    /**
     * The capability gates its providers on the model and width
     * `KB_EMBEDDING_MODEL` and `EMBEDDING_OUTPUT_DIMS` name, but what matters
     * here is the target this call actually embeds with: a knowledge base keeps
     * the model and width it was created with, so one created before the
     * deployment default changed must still resolve its own family's transports.
     * Both are substituted — the model alone would leave the deployment's width
     * being validated against this base's family, which rejects the chain
     * outright for a base whose family accepts a width the deployment's does not.
     */
    KB_EMBEDDING_MODEL: model,
    EMBEDDING_OUTPUT_DIMS: String(dimensions),
    ...(workspaceKey ? { OPENAI_API_KEY: workspaceKey.apiKey } : {}),
  }

  const factories = {
    'azure-openai': () => resolveAzureProvider(model, info, dimensions),
    openai: () =>
      resolveKeyedProvider(
        'openai',
        model,
        info,
        dimensions,
        workspaceKey?.apiKey ?? resolveEnvironmentOpenAIKey(),
        Boolean(workspaceKey)
      ),
    openrouter: () =>
      env.OPENROUTER_API_KEY
        ? resolveKeyedProvider('openrouter', model, info, dimensions, env.OPENROUTER_API_KEY, false)
        : null,
    /**
     * Gemini, Ollama, and Bedrock are declared on the capability because they serve
     * knowledge embeddings, but never through this chain: it is built only for
     * OpenAI models (the guard above returns for everything else), and the
     * capability's own family gating marks them inactive here for the same
     * reason. `wireFallback` throws if a provider it resolved as ready returns
     * null, so this stays a loud failure rather than a silent wrong provider if
     * either assumption ever stops holding.
     */
    gemini: () => null,
    ollama: () => null,
    bedrock: () => null,
  } satisfies FallbackFactories<typeof KNOWLEDGE_EMBEDDINGS_CAPABILITY, ResolvedProvider>

  return wireFallback<typeof KNOWLEDGE_EMBEDDINGS_CAPABILITY, ResolvedProvider>({
    definition: KNOWLEDGE_EMBEDDINGS_CAPABILITY,
    values: capabilityValues,
    factories,
    shouldFallback: (error) => !options.signal?.aborted && isTransientEmbeddingError(error),
    onFailure(providerId, error) {
      logger.warn(
        'Knowledge embedding provider failed; continuing fallback chain',
        isEmbeddingQuotaExhaustion(error)
          ? { providerId, quotaExhausted: true }
          : { providerId, error }
      )
    },
  })
}

/** @internal Exported for deterministic hosted/self-hosted routing tests. */
export async function assertKnowledgeEmbeddingCapacityForDeployment(
  options: KnowledgeProviderOptions,
  hosted: boolean
): Promise<void> {
  options.signal?.throwIfAborted()
  const fallback = await resolveKnowledgeFallback(options, hosted)
  const providers = fallback?.providers ?? [
    await resolveProvider(options.model ?? DEFAULT_EMBEDDING_MODEL, options),
  ]
  const errors: EmbeddingQuotaExhaustedError[] = []
  for (const provider of providers) {
    options.signal?.throwIfAborted()
    const exhausted = await isEmbeddingQuotaCircuitOpen(embeddingAdmissionIdentity(provider))
    options.signal?.throwIfAborted()
    if (!exhausted) return
    errors.push(new EmbeddingQuotaExhaustedError(provider.providerId, undefined, provider.isBYOK))
  }
  if (errors.length === 1) throw errors[0]
  throw new AggregateError(
    errors,
    'Every configured knowledge embedding provider has exhausted quota'
  )
}

/** Avoids downloading, parsing, and OCR when every usable provider is already paused for quota. */
export async function assertKnowledgeEmbeddingCapacity(
  options: KnowledgeProviderOptions
): Promise<void> {
  return assertKnowledgeEmbeddingCapacityForDeployment(options, isHosted)
}

/** @internal Exported for deterministic hosted/self-hosted routing tests. */
export async function embedKnowledgeForDeployment(
  texts: string[],
  options: KnowledgeEmbedOptions,
  hosted: boolean
): Promise<EmbedResult> {
  options.signal?.throwIfAborted()
  const fallback = await resolveKnowledgeFallback(options, hosted)
  if (!fallback) return embed(texts, options)
  const model = options.model ?? DEFAULT_EMBEDDING_MODEL
  const info = getEmbeddingModelInfo(model)
  return embedBatches(
    texts,
    { providers: fallback.providers, execute: (operation) => fallback.execute(operation) },
    catalogBatchPlan(model, info, resolveDimensions(info, options.dimensions), options)
  )
}

/** Generates KB document/query embeddings with opt-in self-hosted OpenRouter fallback. */
export async function embedKnowledge(
  texts: string[],
  options: KnowledgeEmbedOptions
): Promise<EmbedResult> {
  return embedKnowledgeForDeployment(texts, options, isHosted)
}
