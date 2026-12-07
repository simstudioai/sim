import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import {
  assertKnownSizeWithinLimit,
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { fetchFalAIResult } from '@/lib/media/falai-result'
import { hostedKeyMetrics } from '@/lib/monitoring/metrics'
import type { FalAICostMetadata, FalAIMediaKind } from '@/lib/tools/falai-pricing'

const logger = createLogger('FalMediaClient')

// Generated media (esp. video) can be large.
export const MAX_MEDIA_BYTES = 250 * 1024 * 1024
const MAX_MEDIA_JSON_BYTES = 4 * 1024 * 1024
const POLL_INTERVAL_MS = 3000
/**
 * Longest a queued generation may take, whatever the caller allows: past it the request is
 * cancelled and fails. Also sent as fal's start deadline, so a request still queued then never runs.
 */
const FAL_QUEUE_MAX_MS = 30 * 60 * 1000
const FAL_CANCEL_TIMEOUT_MS = 5000
/**
 * The submit is never cut short by the caller: an interrupted POST fal may already have accepted
 * would leave a generation running that nothing can cancel. It has its own bound instead.
 */
const FAL_SUBMIT_TIMEOUT_MS = 60_000

/**
 * A generation on a hosted Fal.ai key: the Mothership tool spending it, the env var the key came
 * from, and how a request fal completes is billed.
 */
interface FalQueueJob {
  tool: 'generate_audio' | 'generate_video'
  envVarName: string
  /** Chooses the fallback floor when neither a receipt nor an estimate prices the request. */
  mediaKind: FalAIMediaKind
  onCost: FalCostRecorder
}

/**
 * Statuses fal answers when the hosted account itself refuses the call (a revoked key, or an
 * account locked for an exhausted balance), so every generation fails until someone acts.
 */
const FAL_ACCOUNT_REFUSAL_STATUSES = new Set([401, 402, 403])

/**
 * Resolves a hosted Fal.ai API key from the numbered env pool
 * (FALAI_API_KEY_COUNT + FALAI_API_KEY_1..N), round-robined by minute,
 * mirroring getRotatingApiKey. Falls back to a single FALAI_API_KEY for dev.
 */
export function getFalApiKey(): { apiKey: string; envVarName: string } {
  const count = Number.parseInt(process.env.FALAI_API_KEY_COUNT || '0', 10)
  const keys: Array<{ apiKey: string; envVarName: string }> = []
  for (let i = 1; i <= count; i++) {
    const envVarName = `FALAI_API_KEY_${i}`
    const apiKey = process.env[envVarName]
    if (apiKey) keys.push({ apiKey, envVarName })
  }
  if (keys.length === 0 && process.env.FALAI_API_KEY) {
    keys.push({ apiKey: process.env.FALAI_API_KEY, envVarName: 'FALAI_API_KEY' })
  }
  if (keys.length === 0) {
    throw new Error(
      'No hosted Fal.ai API key configured. Set FALAI_API_KEY_COUNT and FALAI_API_KEY_1..N.'
    )
  }
  const index = new Date().getMinutes() % keys.length
  return keys[index]
}

export function getStringProp(
  record: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' ? value : undefined
}

export function getNumberProp(
  record: Record<string, unknown> | undefined,
  key: string
): number | undefined {
  const value = record?.[key]
  return typeof value === 'number' ? value : undefined
}

function falQueueUrl(
  endpoint: string,
  requestId: string,
  path: 'status' | 'response' | 'cancel'
): string {
  return `https://queue.fal.run/${endpoint}/requests/${requestId}/${path}`
}

function falErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (isRecordLike(error)) return getStringProp(error, 'message') || JSON.stringify(error)
  return 'Unknown Fal.ai error'
}

export interface FalQueueResult {
  requestId: string
  data: Record<string, unknown>
  cost: FalAICostMetadata
}

/**
 * Submit input to a Fal.ai queue endpoint, poll to completion, and return the
 * result JSON. Shared by the video and audio generators. Every request and wait ends when
 * `signal` aborts or {@link FAL_QUEUE_MAX_MS} passes; a submitted request is then cancelled.
 * A request fal completes is billed through `job.onCost` exactly once, before anything else can
 * fail it: fetching its result included.
 */
export async function runFalQueue(
  endpoint: string,
  input: Record<string, unknown>,
  apiKey: string,
  job: FalQueueJob,
  signal?: AbortSignal
): Promise<FalQueueResult> {
  const ceiling = new AbortController()
  const ceilingTimer = setTimeout(
    () => ceiling.abort(new Error('Fal.ai generation timed out')),
    FAL_QUEUE_MAX_MS
  )
  const queueSignal = signal ? AbortSignal.any([signal, ceiling.signal]) : ceiling.signal
  try {
    return await submitAndPollFalQueue(endpoint, input, apiKey, job, queueSignal)
  } finally {
    clearTimeout(ceilingTimer)
  }
}

async function submitAndPollFalQueue(
  endpoint: string,
  input: Record<string, unknown>,
  apiKey: string,
  job: FalQueueJob,
  queueSignal: AbortSignal
): Promise<FalQueueResult> {
  // Only a submit already under way outlives its caller; a stopped call never starts one.
  queueSignal.throwIfAborted()
  const createResponse = await outboundFetch(`https://queue.fal.run/${endpoint}`, {
    method: 'POST',
    headers: {
      Authorization: `Key ${apiKey}`,
      'Content-Type': 'application/json',
      'X-Fal-Request-Timeout': String(FAL_QUEUE_MAX_MS / 1000),
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(FAL_SUBMIT_TIMEOUT_MS),
  })
  if (!createResponse.ok) {
    if (FAL_ACCOUNT_REFUSAL_STATUSES.has(createResponse.status)) {
      hostedKeyMetrics.recordFailed({
        provider: 'falai',
        tool: job.tool,
        key: job.envVarName,
        reason: 'auth',
      })
    }
    const err = await readResponseTextWithLimit(createResponse, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'Fal.ai create error response',
    }).catch(() => '')
    throw new Error(`Fal.ai API error: ${createResponse.status} - ${err}`)
  }

  const createData = await readResponseJsonWithLimit(createResponse, {
    maxBytes: MAX_MEDIA_JSON_BYTES,
    label: 'Fal.ai create response',
  })
  if (!isRecordLike(createData)) throw new Error('Invalid Fal.ai queue response')

  const requestId = getStringProp(createData, 'request_id')
  if (!requestId) throw new Error('Fal.ai queue response missing request_id')

  const cancelUrl =
    getStringProp(createData, 'cancel_url') || falQueueUrl(endpoint, requestId, 'cancel')
  try {
    return await pollFalQueue(endpoint, requestId, createData, apiKey, job, queueSignal)
  } catch (error) {
    if (queueSignal.aborted) await cancelFalRequest(cancelUrl, apiKey, requestId)
    throw error
  }
}

async function pollFalQueue(
  endpoint: string,
  requestId: string,
  createData: Record<string, unknown>,
  apiKey: string,
  job: FalQueueJob,
  signal: AbortSignal
): Promise<FalQueueResult> {
  const statusUrl =
    getStringProp(createData, 'status_url') || falQueueUrl(endpoint, requestId, 'status')
  const responseUrl =
    getStringProp(createData, 'response_url') || falQueueUrl(endpoint, requestId, 'response')

  for (;;) {
    await interruptibleSleep(POLL_INTERVAL_MS, signal)
    signal.throwIfAborted()

    const statusResponse = await outboundFetch(statusUrl, {
      headers: { Authorization: `Key ${apiKey}` },
      signal,
    })
    if (!statusResponse.ok) {
      const body = await readResponseTextWithLimit(statusResponse, {
        maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
        label: 'Fal.ai status error response',
      }).catch(() => '')
      throw new Error(
        `Fal.ai status check failed: ${statusResponse.status}${body ? ` - ${body}` : ''}`
      )
    }

    const statusData = await readResponseJsonWithLimit(statusResponse, {
      maxBytes: MAX_MEDIA_JSON_BYTES,
      label: 'Fal.ai status response',
    })
    if (!isRecordLike(statusData)) throw new Error('Invalid Fal.ai status response')

    const status = getStringProp(statusData, 'status')
    if (status === 'COMPLETED') {
      const resultUrl = getStringProp(statusData, 'response_url') || responseUrl
      return fetchCompletedFalResult(endpoint, requestId, resultUrl, apiKey, job, {
        signal,
        queueError: statusData.error,
      })
    }

    if (['ERROR', 'FAILED', 'CANCELLED'].includes(status || '')) {
      throw new Error(`Fal.ai generation failed: ${falErrorMessage(statusData.error)}`)
    }
  }
}

/**
 * Reads a completed request's result and bills it. fal charges for a completed request whatever
 * happens next, so the cost is recorded even when the result fetch fails or a Stop lands in it;
 * only a failure fal reports as the model's own, with no receipt, goes unbilled.
 */
async function fetchCompletedFalResult(
  endpoint: string,
  requestId: string,
  resultUrl: string,
  apiKey: string,
  job: FalQueueJob,
  { signal, queueError }: { signal: AbortSignal; queueError: unknown }
): Promise<FalQueueResult> {
  let cost: FalAICostMetadata | undefined
  let data: unknown
  let failed = false
  let failure: unknown
  try {
    const result = await fetchFalAIResult({
      fetchResponse: (resultSignal) =>
        outboundFetch(resultUrl, {
          headers: { Authorization: `Key ${apiKey}` },
          signal: resultSignal,
        }),
      apiKey,
      endpointId: endpoint,
      mediaKind: job.mediaKind,
      requestId,
      trackCost: true,
      onCost: (value) => {
        cost = value
      },
      signal,
      maxResponseBytes: MAX_MEDIA_JSON_BYTES,
      queueError: queueError || undefined,
    })
    data = result.data
  } catch (error) {
    failed = true
    failure = error
  }

  if (cost) {
    try {
      await job.onCost(cost, { envVarName: job.envVarName })
    } catch (billingError) {
      // The generation's own failure is what its caller must see; a lost charge is logged.
      if (!failed) throw billingError
      logger.error('Fal.ai cost recording failed for a failed generation', {
        endpoint,
        requestId,
        error: getErrorMessage(billingError),
      })
    }
  }
  if (failed) throw failure
  if (!isRecordLike(data)) throw new Error('Invalid Fal.ai result response')
  if (!cost) throw new Error('Fal.ai result returned without a cost')
  return { requestId, data, cost }
}

/**
 * Asks fal to drop a request nobody will read: a queued request never runs, and a running
 * one is signalled to stop. Best effort; the generation already failed either way.
 */
export async function cancelFalRequest(cancelUrl: string, apiKey: string, requestId: string) {
  try {
    // boundary-raw-fetch: cancels a request on the external Fal.ai queue
    const response = await outboundFetch(cancelUrl, {
      method: 'PUT',
      headers: { Authorization: `Key ${apiKey}` },
      signal: AbortSignal.timeout(FAL_CANCEL_TIMEOUT_MS),
    })
    await response.body?.cancel()
    // 400 means the request already finished, so there is nothing left to stop.
    if (!response.ok && response.status !== 400)
      throw new Error(`Fal.ai cancellation returned ${response.status}`)
  } catch (error) {
    logger.warn('Fal.ai request cancellation failed', {
      requestId,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Records a completed generation's cost; called at most once per generation. `envVarName` names
 * the hosted key that ran it, so a later exact-cost settlement reads the same key.
 */
export type FalCostRecorder = (
  cost: FalAICostMetadata,
  hostedKey: { envVarName: string }
) => Promise<void>

/**
 * Pull the output media URL out of a Fal.ai result, tolerating the various
 * shapes different models return (string url, { url }, nested arrays).
 */
export function extractFalMediaUrl(
  data: Record<string, unknown>,
  keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'string') return value
    if (isRecordLike(value)) {
      const url = getStringProp(value, 'url')
      if (url) return url
    }
    if (Array.isArray(value)) {
      const first = value.find(isRecordLike) as Record<string, unknown> | undefined
      const url = getStringProp(first, 'url')
      if (url) return url
    }
  }
  return undefined
}

/** Securely download a generated media URL (or inline data URI) to a buffer. */
export async function downloadFalMedia(
  url: string,
  signal?: AbortSignal
): Promise<{ buffer: Buffer; contentType: string }> {
  signal?.throwIfAborted()
  if (url.startsWith('data:')) {
    const match = /^data:([^;]+);base64,(.+)$/u.exec(url)
    if (!match) throw new Error('Invalid data URI media response')
    const buffer = Buffer.from(match[2], 'base64')
    assertKnownSizeWithinLimit(buffer.length, MAX_MEDIA_BYTES, 'inline media response')
    return { contentType: match[1], buffer }
  }

  const validation = await validateUrlWithDNS(url, 'mediaUrl', 'contentFetch', { signal })
  if (!validation.isValid) {
    throw new Error(validation.error)
  }

  const response = await secureFetchWithPinnedIP(url, validation.resolvedIP, {
    profile: 'contentFetch',
    method: 'GET',
    maxResponseBytes: MAX_MEDIA_BYTES,
    signal,
  })
  if (!response.ok) {
    await readResponseTextWithLimit(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'generated media error response',
    }).catch(() => '')
    throw new Error(`Failed to download generated media: ${response.status}`)
  }

  const contentType = response.headers.get('content-type') || 'application/octet-stream'
  const buffer = await readResponseToBufferWithLimit(response, {
    maxBytes: MAX_MEDIA_BYTES,
    label: 'generated media download',
  })
  return { buffer, contentType }
}

export { logger as falMediaLogger }
