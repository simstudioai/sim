import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { canonicalJson } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { sanitizeForJsonb } from '@sim/utils/string'
import type { GuardrailsMaskBatchResult, PiiMaskPriority } from '@/lib/api/contracts'
import { generateInternalToken } from '@/lib/auth/internal'
import { env, envNumber } from '@/lib/core/config/env'
import { getInternalApiBaseUrl } from '@/lib/core/utils/urls'
import { chunkIndicesByBudget } from '@/lib/guardrails/pii-batching'
import type { CustomPiiPattern } from '@/lib/guardrails/pii-entities'

const logger = createLogger('PiiMaskClient')

/**
 * Max in-flight mask-batch requests per call. Each request is a CPU-heavy NER
 * batch — default 64, sized to saturate the load-balanced Presidio fleet behind
 * the internal ALB (which spreads each request across tasks). Effective throughput
 * is capped by fleet worker capacity, so past that this just queues; tune via
 * `PII_MASK_CHUNK_CONCURRENCY` to the fleet size (and lower to 1 for a single
 * self-hosted instance). No request timeout: masking a large batch is slow and the
 * (scaled) Presidio service is expected to eventually respond; an unreachable
 * service still rejects fast (connection refused) so the caller scrubs.
 */
const CHUNK_CONCURRENCY = envNumber(env.PII_MASK_CHUNK_CONCURRENCY, 64, { min: 1, integer: true })

/**
 * Attempts per chunk for transient failures (network errors, timeouts, and the
 * statuses in {@link RETRYABLE_STATUSES}), the 3-attempt default of the AWS SDK
 * standard retry mode and the OpenAI and Anthropic SDKs. A large payload fans out into many chunk requests, so one blip (a
 * dropped connection, a Presidio worker restart, a request queued behind a busy
 * fleet) must not fail the whole redaction. The budget stays small because every
 * retry re-runs the chunk's full NER pass, so a chunk that fails on its own input (a
 * 500 from a recognizer) only repeats that work before reaching the fail-safe.
 * Without a `Retry-After`, the jittered backoff spans about 1.5s; an outage
 * (502/503) that outlasts it falls to the caller's fail-safe, which with
 * {@link MaskPIIBatchOptions.failedChunkPlaceholder} also scrubs chunks not yet sent.
 * A 504 is final: the route returns it when the chunk outlasted Presidio's load
 * balancer, and sending it again would only repeat that work. Any other status and
 * shape mismatches throw immediately.
 */
const MAX_CHUNK_ATTEMPTS = 3

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503])

class MaskChunkHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs: number | null
  ) {
    super(message)
    this.name = 'MaskChunkHttpError'
  }
}

function isRetryableChunkError(error: unknown): boolean {
  if (error instanceof MaskChunkHttpError) {
    return RETRYABLE_STATUSES.has(error.status)
  }
  // A rejected fetch (connection refused/reset, DNS, socket drop) is transient —
  // Node wraps these in TypeError('fetch failed'). Runtime-level request
  // timeouts (undici's default 300s headers/body timeout, Bun's TimeoutError)
  // and mid-flight socket closes surface with their own names/codes per runtime;
  // all are congestion or connection churn, not a deterministic failure: a chunk
  // queued behind a saturated Presidio fleet must retry, not fail the payload.
  if (error instanceof TypeError) {
    return true
  }
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown }
  if (name === 'TimeoutError' || name === 'HeadersTimeoutError' || name === 'BodyTimeoutError') {
    return true
  }
  return (
    typeof code === 'string' &&
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'EPIPE',
      'ETIMEDOUT',
      'ConnectionClosed',
      'ConnectionRefused',
    ].includes(code)
  )
}

/**
 * Statuses that mean the service is down rather than that one request was bad:
 * the load balancer has no healthy target (502/503), or the mask-batch route
 * could not reach Presidio (503). A 500 is retried but never read as an outage —
 * Presidio answers 500 for deterministic per-input failures too (an input that
 * raises inside a recognizer), and one such chunk must not scrub the rest of the
 * payload.
 */
const OUTAGE_STATUSES = new Set([502, 503])

function isOutageError(error: unknown): boolean {
  if (error instanceof MaskChunkHttpError) {
    return OUTAGE_STATUSES.has(error.status)
  }
  return isRetryableChunkError(error)
}

interface MaskPIIBatchOptions {
  /**
   * When set, a chunk that cannot be masked has each of its strings replaced with
   * this value instead of rejecting the call, so one bad chunk costs only its own
   * strings. After an outage (see {@link OUTAGE_STATUSES}) exhausts a chunk's
   * retries, chunks not yet sent are replaced the same way.
   */
  failedChunkPlaceholder?: string
  /** Results of earlier calls of the same run, reused and extended (see {@link PiiMaskMemo}). */
  memo?: PiiMaskMemo
  /** How Presidio schedules these requests; it treats a request without one as interactive. */
  priority?: PiiMaskPriority
}

/**
 * Masked results of one execution's mask calls, keyed by original string and kept
 * per policy (entity types, language, custom patterns), so a result is reused only
 * under the policy that produced it. An execution log masks its trace spans and
 * then the rest of the run (block states, block logs, final output), which repeat
 * the same block outputs, so the second call sends only what the first did not.
 * A scrubbed string is never recorded. Created for one run's log finalization and
 * never shared across runs.
 */
export class PiiMaskMemo {
  private readonly byPolicy = new Map<string, Map<string, string>>()

  /** This policy's original-to-masked results, created on first use. */
  forPolicy(
    entityTypes: string[],
    language: string | undefined,
    customPatterns: CustomPiiPattern[] | undefined
  ): Map<string, string> {
    const policy = canonicalJson([entityTypes, language, customPatterns ?? []])
    let results = this.byPolicy.get(policy)
    if (!results) {
      results = new Map()
      this.byPolicy.set(policy, results)
    }
    return results
  }
}

interface MaskPIIBatchResult {
  /** Masked strings, aligned 1:1 with the input. */
  masked: string[]
  /** How many of them are {@link MaskPIIBatchOptions.failedChunkPlaceholder} instead. */
  scrubbedCount: number
}

/**
 * Mask PII across many strings via the internal app-container endpoint.
 *
 * Only the app task reaches the Presidio service (it holds `PII_URL`), but the
 * log-redaction persist path also runs inside the trigger.dev runtime — so
 * redaction always routes through HTTP, the same way the guardrails tool does.
 * Each distinct string is sent once, however often it occurs (an execution log
 * repeats every block output across its block state, block log, loop state, and
 * final output), and its result is copied to every occurrence. Masking is a
 * function of the string and the policy, so this changes nothing but the work.
 * Strings are grouped into byte/count-budgeted chunks (keeping each request far
 * under the 10MB Next body limit) and the chunks are sent with bounded
 * concurrency, so a large payload fans out rather than serializing; order is
 * preserved, so the returned `masked` array matches `texts` length.
 *
 * Transient chunk failures (network errors and {@link RETRYABLE_STATUSES}) retry with jittered
 * backoff (see {@link MAX_CHUNK_ATTEMPTS}); only a deterministic failure or an
 * exhausted retry budget fails a chunk. By default a failed chunk rejects the
 * whole call, so the caller can apply its own fail-safe (scrubbing rather than
 * leaking); see {@link MaskPIIBatchOptions.failedChunkPlaceholder} to contain
 * the damage to that chunk instead.
 */
export async function maskPIIBatchViaHttp(
  texts: string[],
  entityTypes: string[],
  language?: string,
  customPatterns?: CustomPiiPattern[],
  options: MaskPIIBatchOptions = {}
): Promise<MaskPIIBatchResult> {
  if (texts.length === 0) return { masked: [], scrubbedCount: 0 }

  const url = `${getInternalApiBaseUrl()}/api/guardrails/mask-batch`
  const placeholder = options.failedChunkPlaceholder
  const memo = options.memo?.forPolicy(entityTypes, language, customPatterns)

  // One slot per distinct string, holding its result once known: from the memo,
  // or the string itself until its chunk is masked.
  const values: string[] = []
  const slotByText = new Map<string, number>()
  const pendingSlots: number[] = []
  const slots = texts.map((text) => {
    let slot = slotByText.get(text)
    if (slot === undefined) {
      slot = values.length
      slotByText.set(text, slot)
      const known = memo?.get(text)
      values.push(known ?? text)
      if (known === undefined) pendingSlots.push(slot)
    }
    return slot
  })
  const pendingTexts = pendingSlots.map((slot) => values[slot])

  const scrubbedSlots = new Set<number>()
  let serviceUnavailable = false
  let firstFailure: unknown

  const scrubChunk = (indices: number[], value: string) => {
    for (const i of indices) {
      values[pendingSlots[i]] = value
      scrubbedSlots.add(pendingSlots[i])
    }
  }

  await mapWithConcurrency(
    chunkIndicesByBudget(pendingTexts),
    CHUNK_CONCURRENCY,
    async (indices) => {
      if (serviceUnavailable && placeholder !== undefined) {
        scrubChunk(indices, placeholder)
        return
      }
      try {
        const chunk = indices.map((i) => pendingTexts[i])
        const out = await postChunk(
          url,
          chunk,
          entityTypes,
          language,
          customPatterns,
          options.priority
        )
        if (out.length !== chunk.length) {
          throw new Error('PII mask-batch returned an unexpected result')
        }
        indices.forEach((i, k) => {
          values[pendingSlots[i]] = out[k]
          memo?.set(pendingTexts[i], out[k])
        })
      } catch (error) {
        if (placeholder === undefined) throw error
        if (isOutageError(error)) serviceUnavailable = true
        firstFailure ??= error
        scrubChunk(indices, placeholder)
      }
    }
  )

  const masked = slots.map((slot) => values[slot])
  const scrubbedCount = slots.filter((slot) => scrubbedSlots.has(slot)).length

  if (scrubbedCount > 0) {
    logger.error('PII masking failed for some chunks; replaced their strings', {
      error: getErrorMessage(firstFailure),
      scrubbedCount,
      stringCount: texts.length,
      serviceUnavailable,
    })
  }

  return { masked, scrubbedCount }
}

async function postChunk(
  url: string,
  texts: string[],
  entityTypes: string[],
  language: string | undefined,
  customPatterns: CustomPiiPattern[] | undefined,
  priority: PiiMaskPriority | undefined
): Promise<string[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await postChunkOnce(url, texts, entityTypes, language, customPatterns, priority)
    } catch (error) {
      if (attempt >= MAX_CHUNK_ATTEMPTS || !isRetryableChunkError(error)) {
        throw error
      }
      const retryAfterMs = error instanceof MaskChunkHttpError ? error.retryAfterMs : null
      await sleep(backoffWithJitter(attempt, retryAfterMs))
    }
  }
}

async function postChunkOnce(
  url: string,
  texts: string[],
  entityTypes: string[],
  language: string | undefined,
  customPatterns: CustomPiiPattern[] | undefined,
  priority: PiiMaskPriority | undefined
): Promise<string[]> {
  // Mint per attempt: a single token (5min TTL) can expire mid-batch when a
  // large execution fans out into many sequential chunk requests.
  const token = await generateInternalToken()

  // boundary-raw-fetch: internal server-to-server call to the app container (internal JWT auth, configurable base URL)
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      // The route refuses any NUL in a request body, so a log string carrying one would
      // fail its whole chunk. Replacing it with U+FFFD (the substitution Presidio already
      // gets for unpaired surrogates) is length-preserving, so no detected span moves.
      texts: texts.map(sanitizeForJsonb),
      entityTypes,
      language,
      customPatterns,
      priority,
    }),
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new MaskChunkHttpError(
      `PII mask-batch request failed (${response.status}): ${detail.slice(0, 200)}`,
      response.status,
      parseRetryAfter(response.headers.get('retry-after'))
    )
  }

  const data = (await response.json()) as GuardrailsMaskBatchResult | null
  if (!data || !Array.isArray(data.masked)) {
    throw new Error('PII mask-batch returned an unexpected result')
  }
  return data.masked
}
