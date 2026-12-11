import { isRecordLike } from '@sim/utils/object'
import { withinDeadline } from '@/lib/core/utils/deadline'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
} from '@/lib/core/utils/stream-limits'

const FALAI_RESULT_TIMEOUT_MS = 30_000
const SAFE_ERROR_TYPES = new Set([
  'content_policy_violation',
  'no_media_generated',
  'internal_server_error',
  'generation_timeout',
  'downstream_service_error',
  'downstream_service_unavailable',
  'value_error',
  'missing',
  'string_type',
  'int_parsing',
  'enum',
  'image_too_large',
  'image_too_small',
])

interface FalAIResultResponse {
  ok: boolean
  status: number
  body: ReadableStream<Uint8Array> | null
  headers: { get(name: string): string | null }
}

/** A fal result error, without provider messages or inputs that may echo private content. */
export class FalAIResultError extends Error {
  readonly status: number

  constructor(providerStatus: number | undefined, errorTypes: string[]) {
    super(
      `Fal.ai result unavailable${providerStatus ? ` (HTTP ${providerStatus})` : ''}${errorTypes.length ? `: ${errorTypes.join(', ')}` : ''}`
    )
    this.name = 'FalAIResultError'
    this.status = providerStatus === 422 ? 422 : 502
  }
}

function safeErrorTypes(value: unknown): string[] {
  const details = isRecordLike(value) && Array.isArray(value.detail) ? value.detail : [value]
  return [
    ...new Set(
      details.flatMap((detail) =>
        isRecordLike(detail) && typeof detail.type === 'string' && SAFE_ERROR_TYPES.has(detail.type)
          ? [detail.type]
          : []
      )
    ),
  ]
}

/** Fetches a completed fal request's result, bounded by its own deadline. */
export async function fetchFalAIResult({
  fetchResponse,
  signal,
  maxResponseBytes,
  queueError,
}: {
  fetchResponse: (signal: AbortSignal) => Promise<FalAIResultResponse>
  signal?: AbortSignal
  maxResponseBytes: number
  queueError?: unknown
}): Promise<{ data: unknown }> {
  const data = await withinDeadline(
    async (resultSignal) => {
      if (queueError) throw new FalAIResultError(undefined, safeErrorTypes(queueError))
      const response = await fetchResponse(resultSignal)
      if (!response.ok) {
        const errorData = await readResponseJsonWithLimit(response, {
          maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
          label: 'Fal.ai result error response',
          signal: resultSignal,
        }).catch(() => undefined)
        throw new FalAIResultError(response.status, safeErrorTypes(errorData))
      }
      return readResponseJsonWithLimit(response, {
        maxBytes: maxResponseBytes,
        label: 'Fal.ai result response',
        signal: resultSignal,
      })
    },
    Date.now() + FALAI_RESULT_TIMEOUT_MS,
    signal
  )
  signal?.throwIfAborted()
  return { data }
}
