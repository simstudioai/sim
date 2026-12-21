import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { NextRequest, NextResponse } from 'next/server'
import { v2AskOrganizationAssistantContract } from '@/lib/api/contracts/v2/organization-assistant'
import { ORGANIZATION_SEARCH_MAX_BODY_BYTES } from '@/lib/api/contracts/v2/organization-search'
import { parseRequest } from '@/lib/api/server'
import {
  admitV2Request,
  V2_PARSE_DEFAULTS,
  v2InvalidBodyResponse,
  v2RateLimits,
  V2RouteInfrastructureError,
} from '@/lib/api/server/routes'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { v2KnowledgeErrorPolicies } from '@/lib/knowledge/api/route-policies'
import { organizationForms } from '@/lib/knowledge/application/operations'
import { v2Data, v2Error, v2HttpError } from '@/app/api/v2/lib/response'
import { organizationSearchAuth } from '@/ee/sim-search/api/organization-search-auth'
import type { OrganizationSearchChatResult } from '@/ee/sim-search/application/chat'
import type { SearchChatAnswerUpdate } from '@/ee/sim-search/application/chat-answer-stream'
import { askOrganizationAssistant } from '@/ee/sim-search/application/organization-assistant-api'

export const dynamic = 'force-dynamic'
export const revalidate = 0
/** Above the Assistant's own three-minute limit, which answers with an error the caller can read. */
/** Leaves the Assistant's own five-minute limit time to answer with its error. */
export const maxDuration = 360

const logger = createLogger('V2OrganizationAssistantAPI')

const STREAM_HEADERS = {
  'Content-Type': 'application/x-ndjson; charset=utf-8',
  'Cache-Control': 'private, no-store, no-transform',
}
const HEARTBEAT_INTERVAL_MS = 15_000

type StreamEvent =
  | { type: 'heartbeat'; timestamp: string }
  | SearchChatAnswerUpdate
  | { type: 'final'; data: OrganizationSearchChatResult }
  | { type: 'error'; code: string; error: string }

function renderError(error: unknown): NextResponse {
  if (error instanceof Error && error.name === 'AbortError')
    return v2Error('CLIENT_CLOSED_REQUEST', 'Assistant request cancelled')
  const response = v2KnowledgeErrorPolicies.usage.render(error)
  if (response) return response
  logger.error('Assistant request failed', { error: getErrorMessage(error) })
  return v2Error('INTERNAL_ERROR', 'Internal server error')
}

/** A failure after the headers are sent, with the code and message the JSON answer would carry. */
async function errorEvent(error: unknown): Promise<StreamEvent> {
  const { error: body } = await renderError(error).json()
  return { type: 'error', code: body.code, error: body.message }
}

/**
 * Answers as newline-delimited JSON, the format of `POST /api/v2/chat`: a heartbeat at once and every
 * 15 seconds, the answer in `chunk` events, then one `final` or `error`. A question refused before the
 * Assistant starts rejects instead, so it keeps its status. A caller who disconnects stops the run.
 */
async function streamAnswer(
  ask: (stream: {
    signal: AbortSignal
    onStart: () => void
    onAnswer: (update: SearchChatAnswerUpdate) => void
  }) => Promise<OrganizationSearchChatResult>
): Promise<Response> {
  const encoder = new TextEncoder()
  const disconnected = new AbortController()
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let close = () => {}
  let send = (_event: StreamEvent) => {}

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true
      close = () => {
        open = false
        clearInterval(heartbeat)
      }
      send = (event) => {
        if (!open) return
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
        if (event.type !== 'final' && event.type !== 'error') return
        close()
        controller.close()
      }
    },
    cancel(reason) {
      close()
      disconnected.abort(reason)
    },
  })

  const beat = () => send({ type: 'heartbeat', timestamp: new Date().toISOString() })
  let answer: Promise<OrganizationSearchChatResult> | undefined
  const started = new Promise<void>((resolve) => {
    answer = ask({
      signal: disconnected.signal,
      onStart: () => {
        beat()
        heartbeat = setInterval(beat, HEARTBEAT_INTERVAL_MS)
        resolve()
      },
      onAnswer: send,
    })
  })
  await Promise.race([started, answer])

  void answer?.then(
    (data) => send({ type: 'final', data }),
    async (error: unknown) => send(await errorEvent(error))
  )
  return new Response(body, { headers: STREAM_HEADERS })
}

/**
 * POST /api/v2/organizations/{organizationId}/assistant — Ask the organization Assistant.
 *
 * A raw route because `stream` answers with a protocol stream, which the JSON builder cannot express.
 */
export const POST = withRouteHandler(
  async (
    request: NextRequest,
    context: { params: Promise<Record<string, string | string[] | undefined>> }
  ) => {
    const params = await context.params
    const admission = await admitV2Request(
      request,
      organizationForms.chat,
      { authenticate: (incoming) => organizationSearchAuth.authenticate(incoming, params) },
      v2RateLimits.publicApi
    )
    if (!admission.success) return admission.response
    const { principal } = admission.auth

    const parsed = await parseRequest(v2AskOrganizationAssistantContract, request, context, {
      ...V2_PARSE_DEFAULTS,
      invalidJsonResponse: () => v2InvalidBodyResponse(request),
      maxBodyBytes: ORGANIZATION_SEARCH_MAX_BODY_BYTES,
    })
    if (!parsed.success) return parsed.response
    const { organizationId } = parsed.data.params
    const { query, chatId, stream, saveChat, ...filters } = parsed.data.body
    const input = { organizationId, query, chatId, saveChat, filters }

    try {
      if (stream) {
        return await streamAnswer(({ signal, ...listeners }) =>
          askOrganizationAssistant.execute({
            principal,
            input: { ...input, ...listeners, signal: AbortSignal.any([request.signal, signal]) },
            request,
          })
        )
      }
      return v2Data(
        await askOrganizationAssistant.execute({
          principal,
          input: { ...input, signal: request.signal },
          request,
        })
      )
    } catch (error) {
      return renderError(error)
    }
  },
  {
    typedErrorResponse: ({ error }) => v2HttpError(error),
    unhandledErrorResponse: ({ error }) =>
      error instanceof V2RouteInfrastructureError
        ? v2Error('SERVICE_UNAVAILABLE', 'Service temporarily unavailable')
        : v2Error('INTERNAL_ERROR', 'Internal server error'),
  }
)
