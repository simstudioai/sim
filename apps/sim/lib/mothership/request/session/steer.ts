import type { Context } from '@opentelemetry/api'
import { toStringOrNull } from '@sim/utils/coerce'
import { toRecordOrNull } from '@sim/utils/object'
import { SteerDispositionResponse, SteerV2Response } from '@/lib/mothership/generated/protocol'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { mothershipRequestHeaders } from '@/lib/mothership/request/headers'
import { fetchWorker } from '@/lib/mothership/request/worker/fetch'
import { getMothershipBaseURL } from '@/lib/mothership/server/agent-url'

const DEFAULT_STEER_TIMEOUT_MS = 3000

/**
 * What the worker said about a steer: its disposition, or a refusal with the worker's status and
 * `code` (`steering_capacity` 429, `steering_image_limit` 422, `steering_conflict` 409,
 * `steering_target_missing` 404). A success body that does not parse is a refusal with no code.
 */
export type StreamSteeringResult<T> =
  { ok: true; disposition: T } | { ok: false; status: number; code?: string }

async function postSteerRoute<T>(params: {
  path: '/api/streams/steer/v2' | '/api/streams/steer/v2/disposition'
  streamId: string
  userId: string
  chatId: string
  body: Record<string, unknown>
  parse: (body: unknown) => { success: true; data: T } | { success: false }
  timeoutMs?: number
  otelContext?: Context
}): Promise<StreamSteeringResult<T>> {
  const { path, streamId, userId, chatId, body, parse, otelContext } = params
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort('steer_fetch_timeout'),
    params.timeoutMs ?? DEFAULT_STEER_TIMEOUT_MS
  )
  try {
    const mothershipBaseURL = await getMothershipBaseURL({ userId })
    const response = await fetchWorker(`${mothershipBaseURL}${path}`, {
      method: 'POST',
      headers: mothershipRequestHeaders(),
      signal: controller.signal,
      body: JSON.stringify(body),
      otelContext,
      spanName: `sim → worker ${path}`,
      operation: 'steer',
      attributes: {
        [TraceAttr.StreamId]: streamId,
        [TraceAttr.ChatId]: chatId,
      },
    })
    const json: unknown = await response.json().catch(() => null)
    if (response.ok) {
      const parsed = parse(json)
      return parsed.success
        ? { ok: true, disposition: parsed.data }
        : { ok: false, status: response.status }
    }
    const code = toStringOrNull(toRecordOrNull(json)?.code)
    return { ok: false, status: response.status, ...(code === null ? {} : { code }) }
  } finally {
    clearTimeout(timeout)
  }
}

interface SteerTarget {
  streamId: string
  userId: string
  chatId: string
  steeringId: string
  otelContext?: Context
}

/**
 * Steers the live run `streamId` with one immutable text input (`/api/streams/steer/v2`). Sending
 * the same `steeringId` and content again answers the same disposition.
 */
export async function requestStreamSteering(
  params: SteerTarget & { content: string }
): Promise<StreamSteeringResult<SteerV2Response>> {
  const { streamId, steeringId, content } = params
  return postSteerRoute({
    ...params,
    path: '/api/streams/steer/v2',
    body: { messageId: streamId, steeringId, content },
    parse: (body) => SteerV2Response.safeParse(body),
  })
}

/**
 * Reads what became of a steer without sending it (`/api/streams/steer/v2/disposition`): `unknown`
 * while the run is live and holds no input under the id, final once the run has ended.
 */
export async function requestSteerDisposition(
  params: SteerTarget
): Promise<StreamSteeringResult<SteerDispositionResponse>> {
  const { streamId, steeringId } = params
  return postSteerRoute({
    ...params,
    path: '/api/streams/steer/v2/disposition',
    body: { messageId: streamId, steeringId },
    parse: (body) => SteerDispositionResponse.safeParse(body),
  })
}
