import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { stringifyBoundedJson } from '@/lib/core/utils/bounded-json'
import {
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import { fetchWithProviderRetry } from '@/providers/retry'
import { PROVIDER_HEADERS_TIMEOUT_MS } from '@/providers/transport'

const logger = createLogger('EvaluationTransport')

const MAX_EVALUATION_RESPONSE_BYTES = 10 * 1024 * 1024
/** The most a request carries besides its files' bytes, which `MAX_EVALUATION_FILE_BYTES` caps. */
export const MAX_EVALUATION_REQUEST_BYTES = 10 * 1024 * 1024

const MAX_ERROR_RESPONSE_BYTES = 64 * 1024

/**
 * What a failed response says in machine-readable form: the vendor's error code, such as `safety`,
 * or the reason Google gives in the details when its code is only the HTTP status. The message is
 * read for one case no vendor gives a code, too much input, and is never surfaced: vendors quote
 * the request in it.
 */
function describeFailure(text: string): string | undefined {
  try {
    const body: unknown = JSON.parse(text)
    const error = isRecordLike(body) ? body.error : undefined
    if (!isRecordLike(error)) return undefined
    if (typeof error.message === 'string' && /\bexceeds\b.*\btokens?\b/i.test(error.message)) {
      return 'the state, files and questions exceed the model token limit'
    }
    const details = Array.isArray(error.details) ? error.details.filter(isRecordLike) : []
    return [error.code, ...details.map(({ reason }) => reason)].find(
      (code): code is string => typeof code === 'string' && /^[a-z][a-z_]{0,63}$/i.test(code)
    )
  } catch {
    return undefined
  }
}

interface EvaluationHttpRequest {
  /** Vendor name used in error messages. */
  vendor: string
  url: string
  headers: Record<string, string>
  body: unknown
  /** Transport for an endpoint that needs its own. */
  fetch?: typeof fetch
  abortSignal?: AbortSignal
  /** Base64 characters of the files in the body, allowed on top of `MAX_EVALUATION_REQUEST_BYTES`. */
  fileBytes?: number
}

/** Posts one evaluation, retrying transient failures under the shared provider policy. */
export async function postEvaluation({
  vendor,
  url,
  headers,
  body,
  fetch: send = outboundFetch,
  abortSignal,
  fileBytes = 0,
}: EvaluationHttpRequest): Promise<unknown> {
  const payload = stringifyBoundedJson(body, MAX_EVALUATION_REQUEST_BYTES + fileBytes)
  if (payload === undefined) {
    throw new Error(`${vendor} evaluation request exceeds the size or JSON complexity limit`)
  }
  abortSignal?.throwIfAborted()
  const response = await fetchWithProviderRetry(
    () => {
      const timeout = AbortSignal.timeout(PROVIDER_HEADERS_TIMEOUT_MS)
      return send(url, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: payload,
        signal: abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout,
        redirect: 'error',
      })
    },
    { logger, label: vendor, abortSignal }
  )
  if (!response.ok) {
    const text = await readResponseTextWithLimit(response, {
      maxBytes: MAX_ERROR_RESPONSE_BYTES,
      label: `${vendor} evaluation error response`,
      signal: abortSignal,
    }).catch(() => '')
    abortSignal?.throwIfAborted()
    const reason = describeFailure(text)
    throw new Error(
      `${vendor} evaluation failed (HTTP ${response.status}${reason ? `, ${reason}` : ''})`
    )
  }
  return readResponseJsonWithLimit(response, {
    maxBytes: MAX_EVALUATION_RESPONSE_BYTES,
    label: `${vendor} evaluation response`,
    signal: abortSignal,
  })
}
