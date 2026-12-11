import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { LRUCache } from 'lru-cache'
import { isHosted } from '@/lib/core/config/env-flags'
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
import { hostedKeyMetrics } from '@/lib/monitoring/metrics'
import {
  type FalAICostMetadata,
  getFalAICostMetadata,
  getFalAIListPricedCost,
} from '@/lib/tools/falai-pricing'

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

/** Who spent a hosted Fal.ai key: the Mothership tool and the env var the key came from. */
interface FalKeyUse {
  tool: 'generate_audio' | 'generate_video'
  envVarName: string
}

/**
 * Statuses fal answers only when the hosted account itself refuses the call (a revoked key, or
 * an unpaid account), so every generation fails until someone acts.
 */
const FAL_ACCOUNT_REFUSAL_STATUSES = new Set([401, 402])

/**
 * fal also answers 403 for an endpoint this key may not call (a key scope, a private app), which
 * says nothing about the account. Only a 403 whose detail says the account is locked (an
 * exhausted balance or an admin lock) refuses every generation.
 */
const FAL_ACCOUNT_LOCKED_DETAIL = /\buser is locked\b/i

function isFalAccountRefusal(status: number, body: string): boolean {
  if (FAL_ACCOUNT_REFUSAL_STATUSES.has(status)) return true
  return status === 403 && FAL_ACCOUNT_LOCKED_DETAIL.test(body)
}

/**
 * How long a key fal refused is answered locally instead of resubmitted. Short, so a topped-up
 * or rotated account recovers on its own; it only spares fal an agent's back-to-back retries.
 */
const FAL_ACCOUNT_REFUSAL_COOLDOWN_MS = 60_000

/** Refused keys by env var name, holding the status fal answered. */
const refusedKeyCooldowns = new LRUCache<string, number>({
  max: 256,
  ttl: FAL_ACCOUNT_REFUSAL_COOLDOWN_MS,
})

const FAL_TOOL_SUBJECTS: Record<FalKeyUse['tool'], string> = {
  generate_audio: 'Audio generation',
  generate_video: 'Video generation',
}

/**
 * The deployment's own Fal.ai account refused the call, so every generation fails until someone
 * fixes the account. The message is written for the agent: it names whose key failed, says a
 * retry cannot help, and leaves out fal's text, which describes the account (kept in the logs).
 */
export class FalAccountRefusedError extends Error {
  constructor(status: number, tool: FalKeyUse['tool']) {
    const subject = FAL_TOOL_SUBJECTS[tool]
    super(
      isHosted
        ? `${subject} is temporarily unavailable: Sim's media provider account refused the request (HTTP ${status}). This is a problem on Sim's side, not with the request, and retrying will not help. Tell the user ${subject.toLowerCase()} is unavailable right now and to try again later.`
        : `${subject} is unavailable: the Fal.ai API key configured for this deployment was refused (HTTP ${status}). Retrying will not help. Tell the user to ask the deployment's administrator to check the Fal.ai key and account balance.`
    )
    this.name = 'FalAccountRefusedError'
  }
}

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

function getStringProp(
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
}

/**
 * Submit input to a Fal.ai queue endpoint, poll to completion, and return the
 * result JSON. Shared by the video and audio generators. Every request and wait ends when
 * `signal` aborts or {@link FAL_QUEUE_MAX_MS} passes; a submitted request is then cancelled.
 */
export async function runFalQueue(
  endpoint: string,
  input: Record<string, unknown>,
  apiKey: string,
  keyUse: FalKeyUse,
  signal?: AbortSignal
): Promise<FalQueueResult> {
  const ceiling = new AbortController()
  const ceilingTimer = setTimeout(
    () => ceiling.abort(new Error('Fal.ai generation timed out')),
    FAL_QUEUE_MAX_MS
  )
  const queueSignal = signal ? AbortSignal.any([signal, ceiling.signal]) : ceiling.signal
  try {
    return await submitAndPollFalQueue(endpoint, input, apiKey, keyUse, queueSignal)
  } finally {
    clearTimeout(ceilingTimer)
  }
}

async function submitAndPollFalQueue(
  endpoint: string,
  input: Record<string, unknown>,
  apiKey: string,
  keyUse: FalKeyUse,
  queueSignal: AbortSignal
): Promise<FalQueueResult> {
  // Only a submit already under way outlives its caller; a stopped call never starts one.
  queueSignal.throwIfAborted()
  const cooldownStatus = refusedKeyCooldowns.get(keyUse.envVarName)
  if (cooldownStatus !== undefined) throw new FalAccountRefusedError(cooldownStatus, keyUse.tool)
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
    const { status } = createResponse
    const err = await readResponseTextWithLimit(createResponse, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'Fal.ai create error response',
    }).catch(() => '')
    if (isFalAccountRefusal(status, err)) {
      hostedKeyMetrics.recordFailed({
        provider: 'falai',
        tool: keyUse.tool,
        key: keyUse.envVarName,
        reason: 'auth',
      })
      logger.error('Fal.ai refused the configured API key', {
        provider: 'falai',
        tool: keyUse.tool,
        key: keyUse.envVarName,
        status,
        detail: err,
      })
      refusedKeyCooldowns.set(keyUse.envVarName, status)
      throw new FalAccountRefusedError(status, keyUse.tool)
    }
    throw new Error(`Fal.ai API error: ${status} - ${err}`)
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
    return await pollFalQueue(endpoint, requestId, createData, apiKey, queueSignal)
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
      if (statusData.error) {
        throw new Error(`Fal.ai generation failed: ${falErrorMessage(statusData.error)}`)
      }
      const resultResponse = await outboundFetch(
        getStringProp(statusData, 'response_url') || responseUrl,
        {
          headers: { Authorization: `Key ${apiKey}` },
          signal,
        }
      )
      if (!resultResponse.ok) {
        const body = await readResponseTextWithLimit(resultResponse, {
          maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
          label: 'Fal.ai result error response',
        }).catch(() => '')
        throw new Error(
          `Failed to fetch Fal.ai result: ${resultResponse.status}${body ? ` - ${body}` : ''}`
        )
      }
      const resultData = await readResponseJsonWithLimit(resultResponse, {
        maxBytes: MAX_MEDIA_JSON_BYTES,
        label: 'Fal.ai result response',
      })
      if (!isRecordLike(resultData)) throw new Error('Invalid Fal.ai result response')
      return { requestId, data: resultData }
    }

    if (['ERROR', 'FAILED', 'CANCELLED'].includes(status || '')) {
      throw new Error(`Fal.ai generation failed: ${falErrorMessage(statusData.error)}`)
    }
  }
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
 * Bills a request fal has completed. fal charges for it whatever happens next, so the lookup
 * ignores the caller's Stop (it has its own bound) and runs before anything that can still fail
 * the generation on our side: reading the media URL and the download a Stop can end. A request
 * with a known lowest list price is billed below it until fal records the charge.
 */
export async function recordFalCost(
  hostedKey: { apiKey: string; envVarName: string },
  endpointId: string,
  requestId: string,
  onCost: FalCostRecorder,
  lowestListPriceDollars?: number
): Promise<FalAICostMetadata> {
  const lookup = { apiKey: hostedKey.apiKey, endpointId, requestId }
  const cost =
    lowestListPriceDollars === undefined
      ? await getFalAICostMetadata(lookup)
      : await getFalAIListPricedCost(lookup, lowestListPriceDollars)
  await onCost(cost, { envVarName: hostedKey.envVarName })
  return cost
}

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
