import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { backoffWithJitter } from '@sim/utils/retry'
import { isQuotaExhaustionBody } from '@/lib/core/errors/provider-quota'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { stringifyBoundedJson } from '@/lib/core/utils/bounded-json'
import {
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import {
  isRetryableProviderStatus,
  isWithinRetryWindow,
  providerRetryAfterMs,
} from '@/providers/retry'
import { PROVIDER_HEADERS_TIMEOUT_MS, PROVIDER_MAX_RETRIES } from '@/providers/transport'

const MAX_EVALUATION_RESPONSE_BYTES = 10 * 1024 * 1024
export const MAX_EVALUATION_REQUEST_BYTES = 10 * 1024 * 1024

const MAX_ERROR_RESPONSE_BYTES = 64 * 1024

class EvaluationHttpError extends Error {
  constructor(
    vendor: string,
    status: number,
    readonly retryAfterMs: number | null,
    readonly retryable: boolean,
    code: string | undefined
  ) {
    super(`${vendor} evaluation failed (HTTP ${status}${code ? `, ${code}` : ''})`)
    this.name = 'EvaluationHttpError'
  }
}

/**
 * The vendor's machine-readable error code, such as `safety`, or the reason Google gives in the
 * details when its code is only the HTTP status. The message is never surfaced: vendors quote the
 * request in it.
 */
function parseErrorCode(text: string): string | undefined {
  try {
    const body: unknown = JSON.parse(text)
    const error = isRecordLike(body) ? body.error : undefined
    if (!isRecordLike(error)) return undefined
    const details = Array.isArray(error.details) ? error.details.filter(isRecordLike) : []
    return [error.code, ...details.map(({ reason }) => reason)].find(
      (code): code is string => typeof code === 'string' && /^[a-z][a-z_]{0,63}$/i.test(code)
    )
  } catch {
    return undefined
  }
}

async function toHttpError(
  vendor: string,
  response: Response,
  signal: AbortSignal
): Promise<EvaluationHttpError> {
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_ERROR_RESPONSE_BYTES,
    label: `${vendor} evaluation error response`,
    signal,
  }).catch(() => '')
  return new EvaluationHttpError(
    vendor,
    response.status,
    providerRetryAfterMs(response.headers),
    isRetryableProviderStatus(response.status) && !isQuotaExhaustionBody(text),
    parseErrorCode(text)
  )
}

interface EvaluationHttpRequest {
  /** Vendor name used in error messages. */
  vendor: string
  url: string
  headers: Record<string, string>
  body: unknown
  abortSignal?: AbortSignal
}

/** Posts one evaluation, retrying transient failures within the shared provider budget. */
export async function postEvaluation({
  vendor,
  url,
  headers,
  body,
  abortSignal,
}: EvaluationHttpRequest): Promise<unknown> {
  const payload = stringifyBoundedJson(body, MAX_EVALUATION_REQUEST_BYTES)
  if (payload === undefined) {
    throw new Error(`${vendor} evaluation request exceeds the size or JSON complexity limit`)
  }
  for (let attempt = 0; ; attempt++) {
    abortSignal?.throwIfAborted()
    const timeout = AbortSignal.timeout(PROVIDER_HEADERS_TIMEOUT_MS)
    const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout
    let response: Response | undefined
    try {
      signal.throwIfAborted()
      response = await outboundFetch(url, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: payload,
        signal,
        redirect: 'error',
      })
      if (!response.ok) {
        throw await toHttpError(vendor, response, signal)
      }
      return await readResponseJsonWithLimit(response, {
        maxBytes: MAX_EVALUATION_RESPONSE_BYTES,
        label: `${vendor} evaluation response`,
        signal,
      })
    } catch (error) {
      abortSignal?.throwIfAborted()
      const retryable =
        error instanceof EvaluationHttpError
          ? error.retryable
          : !response || timeout.aborted || error instanceof TypeError
      const retryAfterMs = error instanceof EvaluationHttpError ? error.retryAfterMs : null
      if (!retryable || attempt >= PROVIDER_MAX_RETRIES || !isWithinRetryWindow(retryAfterMs)) {
        throw error
      }
      await interruptibleSleep(backoffWithJitter(attempt + 1, retryAfterMs), abortSignal)
    }
  }
}
