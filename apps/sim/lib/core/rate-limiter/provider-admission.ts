import { interruptibleSleep } from '@sim/utils/helpers'
import { env, envNumber } from '@/lib/core/config/env'
import type {
  AtomicAdmissionResult,
  TokenBucketReservation,
} from '@/lib/core/rate-limiter/storage/adapter'
import { createStorageAdapter } from '@/lib/core/rate-limiter/storage/factory'
import type { EmbeddingProviderKind } from '@/lib/embeddings/types'

export interface ProviderIdentity {
  providerId: string
  credentialFingerprint: string
  operation: 'embedding' | 'ocr' | 'vision' | 'rerank'
}

/**
 * Share of a credential's budget the bulk lane may use. Every caller reserves
 * from the aggregate buckets, so the budget is never exceeded; bulk callers
 * also reserve from buckets capped at this share, which leaves an interactive
 * caller headroom instead of a queue behind a crawl's batches.
 */
const BULK_LANE_SHARE = 0.9

interface ProviderAdmissionInput extends ProviderIdentity {
  /** True only for platform-owned credentials resolved on hosted Sim. Does not change bucket identity. */
  isHostedCredential?: boolean
  inputTokens?: number
  /** Provider calls this admission stands for, when one request fans out into several. Defaults to 1. */
  requestCost?: number
  signal?: AbortSignal
  maxWaitMs: number
  /** Bulk work is capped at {@link BULK_LANE_SHARE}; cooldown and quota gates still stop every caller. */
  bulk?: boolean
}

interface EmbeddingAdmissionDefaults {
  /** Provider calls per minute per credential; `Infinity` admits without a request bucket. */
  requestsPerMinute: number
  /** Estimated input tokens per minute per credential; `Infinity` admits without a token bucket. */
  tokensPerMinute: number
}

/** Used where a provider publishes no per-minute limit Sim can meter. */
const UNPUBLISHED_EMBEDDING_LIMITS: EmbeddingAdmissionDefaults = {
  requestsPerMinute: 600,
  tokensPerMinute: 600_000,
}

/**
 * Per-credential embedding budgets when `KB_CONFIG_EMBEDDING_REQUESTS_PER_MINUTE`
 * and `KB_CONFIG_EMBEDDING_TOKENS_PER_MINUTE` are unset. Where a provider
 * publishes a per-minute limit, the default is its lowest paid tier, so a key on
 * that tier stays inside its quota. A set env value replaces the default for
 * every provider, Ollama included.
 *
 * - `openai`: Build tier for text-embedding-3-small and -large, 5,000 RPM and
 *   1,000,000 TPM (https://developers.openai.com/api/docs/models/text-embedding-3-small).
 * - `azure-openai`: Tier 1 Data Zone Standard for text-embedding-3-small and -large,
 *   1,000 RPM and 1,000,000 TPM; a deployment can be assigned less
 *   (https://learn.microsoft.com/en-us/azure/foundry/openai/quotas-limits).
 * - `bedrock`: Titan Text Embeddings V2 on-demand InvokeModel, 6,000 requests and
 *   300,000 tokens per minute in each supported Region
 *   (https://docs.aws.amazon.com/general/latest/gr/bedrock.html).
 * - `ollama`: the operator's own server, so only cooldowns and quota pauses gate it.
 * - `gemini` and `mistral` publish their limits only in the account console,
 *   `openrouter` sets no request cap on paid models, `cohere` counts inputs
 *   (2,000 a minute), not requests or tokens, and `perplexity` publishes a limit
 *   per second by usage tier and no token limit; all five keep the shared default.
 */
const EMBEDDING_ADMISSION_DEFAULTS: Readonly<
  Record<EmbeddingProviderKind, EmbeddingAdmissionDefaults>
> = {
  openai: { requestsPerMinute: 5_000, tokensPerMinute: 1_000_000 },
  'azure-openai': { requestsPerMinute: 1_000, tokensPerMinute: 1_000_000 },
  bedrock: { requestsPerMinute: 6_000, tokensPerMinute: 300_000 },
  ollama: {
    requestsPerMinute: Number.POSITIVE_INFINITY,
    tokensPerMinute: Number.POSITIVE_INFINITY,
  },
  gemini: UNPUBLISHED_EMBEDDING_LIMITS,
  mistral: UNPUBLISHED_EMBEDDING_LIMITS,
  openrouter: UNPUBLISHED_EMBEDDING_LIMITS,
  cohere: UNPUBLISHED_EMBEDDING_LIMITS,
  perplexity: UNPUBLISHED_EMBEDDING_LIMITS,
}

const EMBEDDING_DEFAULTS_BY_PROVIDER = new Map<string, EmbeddingAdmissionDefaults>(
  Object.entries(EMBEDDING_ADMISSION_DEFAULTS)
)

/**
 * Requests admitted in the same instant per embedding credential. The
 * per-minute rate still governs sustained throughput; the burst only decides
 * how many concurrent documents can start a batch together instead of losing a
 * race for a handful of slots while the token budget sits unused.
 */
const EMBEDDING_REQUEST_BURST = 64
const HOSTED_RERANK_REQUEST_BURST = 16
const DEFAULT_REQUEST_BURST = 2

function hostedRerankRequestsPerMinute(): number {
  // env-number-normalized: parsed with Number() below, and an invalid value throws rather than falling back
  const configured =
    env.KB_CONFIG_HOSTED_RERANK_REQUESTS_PER_MINUTE ?? env.KB_CONFIG_RERANK_REQUESTS_PER_MINUTE
  if (configured === undefined) return 600
  const requestsPerMinute = Number(configured)
  if (!Number.isFinite(requestsPerMinute) || requestsPerMinute < 1) {
    throw new Error('Hosted rerank requests per minute must be finite and at least 1')
  }
  return requestsPerMinute
}

/** A local admission wait expired; the document scheduler may retry the work later. */
export class ProviderAdmissionTimeoutError extends Error {
  readonly retryable = false
  readonly status = 429

  constructor(readonly retryAfterMs?: number) {
    super('Provider request admission exceeded the available wait budget')
    this.name = 'ProviderAdmissionTimeoutError'
  }
}

/**
 * Shared per-credential admission for indexing workers and interactive callers.
 * Embedding defaults follow each provider's entry tier
 * ({@link EMBEDDING_ADMISSION_DEFAULTS}); the other budgets are deployment
 * operating budgets. A configured env value replaces any default, and an
 * unbounded dimension reserves no bucket while cooldown and quota gates still apply.
 * The token buckets live in Redis; storage errors fail before the provider
 * request. Capacity is spent only when every dimension and
 * the shared provider cooldown permit the request in one atomic operation.
 */
export async function waitForProviderAdmission(input: ProviderAdmissionInput): Promise<void> {
  input.signal?.throwIfAborted()
  const deadlineAt = Date.now() + input.maxWaitMs
  const key = providerKey(input)
  const isHostedRerank =
    input.operation === 'rerank' && input.providerId === 'cohere' && input.isHostedCredential
  const embeddingDefaults =
    EMBEDDING_DEFAULTS_BY_PROVIDER.get(input.providerId) ?? UNPUBLISHED_EMBEDDING_LIMITS
  const embeddingRequestsPerMinute = envNumber(
    env.KB_CONFIG_EMBEDDING_REQUESTS_PER_MINUTE,
    embeddingDefaults.requestsPerMinute,
    { min: 1 }
  )
  const embeddingTokensPerMinute = envNumber(
    env.KB_CONFIG_EMBEDDING_TOKENS_PER_MINUTE,
    embeddingDefaults.tokensPerMinute,
    { min: 1 }
  )
  const requestsPerMinute =
    input.operation === 'embedding'
      ? embeddingRequestsPerMinute
      : input.operation === 'ocr'
        ? envNumber(env.KB_CONFIG_OCR_REQUESTS_PER_MINUTE, 60, { min: 1 })
        : input.operation === 'vision'
          ? envNumber(env.KB_CONFIG_VISION_REQUESTS_PER_MINUTE, 300, { min: 1 })
          : isHostedRerank
            ? hostedRerankRequestsPerMinute()
            : envNumber(env.KB_CONFIG_RERANK_REQUESTS_PER_MINUTE, 60, { min: 1 })
  const tokenBudget =
    input.operation === 'embedding' &&
    input.inputTokens &&
    Number.isFinite(embeddingTokensPerMinute)
      ? { cost: input.inputTokens, perMinute: embeddingTokensPerMinute }
      : undefined
  const laneShare = input.bulk ? BULK_LANE_SHARE : 1
  if (tokenBudget && tokenBudget.cost > Math.floor(tokenBudget.perMinute * laneShare)) {
    throw new Error('Embedding request exceeds the configured per-credential token budget')
  }
  const requestBurst = Math.min(
    input.operation === 'embedding'
      ? EMBEDDING_REQUEST_BURST
      : isHostedRerank
        ? HOSTED_RERANK_REQUEST_BURST
        : DEFAULT_REQUEST_BURST,
    requestsPerMinute
  )
  const reservations: TokenBucketReservation[] = []
  const reserveBuckets = (bucketKey: string, share: number) => {
    if (tokenBudget) {
      reservations.push({
        key: `${bucketKey}:tokens`,
        cost: tokenBudget.cost,
        config: {
          maxTokens: Math.floor(tokenBudget.perMinute * share),
          refillRate: (tokenBudget.perMinute * share) / 60,
          refillIntervalMs: 1000,
        },
      })
    }
    if (!Number.isFinite(requestsPerMinute)) return
    const requestCost = Math.max(1, input.requestCost ?? 1)
    /**
     * A burst of one leaves no share to carve out, so the lane then matches the
     * aggregate. The bucket always holds at least one request's full cost, so a
     * fan-out wider than the burst still fits and is charged in full; the refill
     * rate keeps the sustained limit.
     */
    const maxTokens = Math.max(1, Math.floor(requestBurst * share), requestCost)
    reservations.push({
      key: `${bucketKey}:requests`,
      cost: requestCost,
      config: {
        maxTokens,
        refillRate: (requestsPerMinute * share) / 60,
        refillIntervalMs: 1000,
      },
    })
  }
  reserveBuckets(key, 1)
  if (input.bulk) reserveBuckets(`${key}:bulk`, BULK_LANE_SHARE)

  /** When the bucket last said capacity returns, so a deadline hit after a sleep reports the wait still left. */
  let capacityAvailableAt: number | undefined
  for (;;) {
    input.signal?.throwIfAborted()
    if (Date.now() >= deadlineAt) {
      const remainingMs =
        capacityAvailableAt === undefined ? undefined : capacityAvailableAt - Date.now()
      throw new ProviderAdmissionTimeoutError(
        remainingMs !== undefined && remainingMs > 0 ? remainingMs : undefined
      )
    }
    if (await isProviderQuotaExhausted(input))
      throw new ProviderQuotaExhaustedError(input.providerId)
    let result: AtomicAdmissionResult
    try {
      result = await createStorageAdapter().consumeTokensAtomically(reservations, {
        cooldownKeys: [`${key}:cooldown`, `${key}:quota`],
        deadlineAt,
        signal: input.signal,
      })
    } catch (error) {
      input.signal?.throwIfAborted()
      throw new ProviderAdmissionStorageError(error)
    }
    input.signal?.throwIfAborted()
    if (Date.now() >= deadlineAt) {
      throw new ProviderAdmissionTimeoutError(result.allowed ? undefined : result.retryAfterMs)
    }
    if (result.allowed) return
    const waitMs = Math.max(1, result.retryAfterMs)
    if (Number.isFinite(waitMs)) capacityAvailableAt = Date.now() + waitMs
    if (!Number.isFinite(waitMs) || waitMs >= deadlineAt - Date.now()) {
      if (await isProviderQuotaExhausted(input))
        throw new ProviderQuotaExhaustedError(input.providerId)
      throw new ProviderAdmissionTimeoutError(Number.isFinite(waitMs) ? waitMs : undefined)
    }
    await interruptibleSleep(waitMs, input.signal)
  }
}

/** Billing changes can take minutes to propagate; deferred ingestion probes again later. */
export const PROVIDER_QUOTA_COOLDOWN_MS = 5 * 60 * 1000

/** Backend failures must never start another provider attempt through message-based retries. */
export class ProviderAdmissionStorageError extends Error {
  readonly retryable = false
  constructor(cause: unknown) {
    super('Provider admission storage is unavailable', { cause })
    this.name = 'ProviderAdmissionStorageError'
  }
}

export class ProviderQuotaExhaustedError extends Error {
  readonly retryable = false
  readonly status = 429
  readonly quotaExhausted = true

  constructor(readonly providerId: string) {
    super(`The ${providerId} provider has exhausted its available quota`)
    this.name = 'ProviderQuotaExhaustedError'
  }
}

function providerKey(identity: ProviderIdentity): string {
  return `provider:${identity.operation}:${identity.providerId}:${identity.credentialFingerprint}`
}

export async function isProviderQuotaExhausted(identity: ProviderIdentity): Promise<boolean> {
  try {
    const until = await createStorageAdapter().getCooldownUntil(`${providerKey(identity)}:quota`)
    return (until?.getTime() ?? 0) > Date.now()
  } catch (error) {
    throw new ProviderAdmissionStorageError(error)
  }
}

/** Extends an existing pause without shortening another worker's later reset. */
export async function recordProviderCooldown(
  identity: ProviderIdentity,
  waitMs: number,
  quotaExhausted = false
): Promise<void> {
  if (!Number.isFinite(waitMs) || waitMs <= 0)
    throw new Error('Provider cooldown must be positive and finite')
  try {
    await createStorageAdapter().setCooldownUntil(
      `${providerKey(identity)}:${quotaExhausted ? 'quota' : 'cooldown'}`,
      new Date(Date.now() + waitMs)
    )
  } catch (error) {
    throw new ProviderAdmissionStorageError(error)
  }
}
