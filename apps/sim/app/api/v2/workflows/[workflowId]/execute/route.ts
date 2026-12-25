import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { workflow as workflowTable } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { authorizeWorkflowByWorkspacePermission } from '@sim/platform-authz/workflow'
import { getErrorMessage } from '@sim/utils/errors'
import { eq } from 'drizzle-orm'
import type { NextRequest } from 'next/server'
import type { ContractParamsInput } from '@/lib/api/contracts'
import type { V2ErrorCode } from '@/lib/api/contracts/v2/error-codes'
import {
  V2_WORKFLOW_RUN_ID_HEADER,
  v2ExecuteWorkflowContract,
} from '@/lib/api/contracts/v2/workflows'
import { parseRequest } from '@/lib/api/server'
import {
  admitOptionalV2Request,
  V2_PARSE_DEFAULTS,
  v2ApiKeyAuth,
  v2InvalidBodyResponse,
  v2RateLimits,
  V2RouteInfrastructureError,
} from '@/lib/api/server/routes'
import { getWorkspaceBilledAccountUserId } from '@/lib/billing/core/attribution'
import { tryAdmit } from '@/lib/core/admission/gate'
import { ADMISSION_ERROR_DESCRIPTOR } from '@/lib/core/admission/transient-failure'
import type { ForbiddenDetailCode } from '@/lib/core/application'
import { executionTimeoutSeconds } from '@/lib/core/execution-limits/types'
import { acceptsMediaType } from '@/lib/core/utils/media-types'
import { generateRequestId } from '@/lib/core/utils/request'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import {
  buildNextCallChain,
  parseCallChain,
  SIM_VIA_HEADER,
  validateCallChain,
} from '@/lib/execution/call-chain'
import { NO_PERSON } from '@/lib/permission-groups/governed-subject'
import {
  PublicApiNotAllowedError,
  validatePublicApiAllowed,
} from '@/lib/permission-groups/permission-check'
import { presentV2RunError, presentV2RunPause, v2WorkflowErrorPolicies } from '@/lib/workflows/api'
import {
  executeManualWorkflowFromBlockOperation,
  executeManualWorkflowOperation,
} from '@/lib/workflows/application/execute-manual-workflow'
import {
  executeWorkflowOperation,
  executeWorkflowVersionOperation,
} from '@/lib/workflows/application/execute-workflow'
import { workflowOperations } from '@/lib/workflows/application/operations'
import {
  executeWorkflowService,
  type ExecuteWorkflowServiceFailure,
  type ExecuteWorkflowServicePendingRun,
  type ExecuteWorkflowServiceResult,
  type ExecuteWorkflowServiceRun,
  type ExecuteWorkflowServiceTerminalResult,
} from '@/lib/workflows/executor/execute-service'
import {
  AGENT_STREAM_PROTOCOL_HEADER_LABEL,
  AGENT_STREAM_PROTOCOL_V1,
  clientAcceptsAgentStreamProtocol,
  hasAgentStreamPolicy,
} from '@/lib/workflows/streaming/agent-stream-protocol'
import { v2Data, v2Error } from '@/app/api/v2/lib/response'

const logger = createLogger('V2WorkflowExecuteAPI')

const WORKFLOW_RESULT_STREAM_CONTENT_TYPE = 'application/x-ndjson'
const WORKFLOW_RESULT_HEARTBEAT_INTERVAL_MS = 15_000
const ndjsonEncoder = new TextEncoder()

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const FAILURE_CODE_BY_STATUS: Record<number, V2ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  402: 'USAGE_LIMIT_EXCEEDED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  408: 'BAD_REQUEST',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
  499: 'CLIENT_CLOSED_REQUEST',
  503: 'SERVICE_UNAVAILABLE',
}

function serviceFailureResponse(failure: ExecuteWorkflowServiceFailure) {
  const code = FAILURE_CODE_BY_STATUS[failure.statusCode] ?? 'INTERNAL_ERROR'
  const isRunIdConflict = failure.code === 'EXECUTION_ID_CONFLICT'
  const detailCode = isRunIdConflict ? 'RUN_ID_CONFLICT' : failure.code
  const headers: Record<string, string> = {}
  if (failure.retryAfterMs !== undefined) {
    headers['Retry-After'] = Math.max(1, Math.ceil(failure.retryAfterMs / 1000)).toString()
  }
  if (failure.executionId) {
    headers[V2_WORKFLOW_RUN_ID_HEADER] = failure.executionId
  }
  return v2Error(code, isRunIdConflict ? 'Run ID has already been used' : failure.message, {
    status: failure.statusCode,
    headers,
    /** An unconfirmed enqueue may already have started a run — reconcile on `runId`, never retry blind. */
    omitRetryAfter: failure.code === 'ASYNC_ENQUEUE_AMBIGUOUS',
    details:
      detailCode || failure.executionId
        ? {
            ...(detailCode ? { code: detailCode } : {}),
            ...(failure.executionId ? { runId: failure.executionId } : {}),
          }
        : undefined,
  })
}

function wantsResultStream(req: NextRequest): boolean {
  return acceptsMediaType(req.headers.get('accept'), WORKFLOW_RESULT_STREAM_CONTENT_TYPE)
}

function encodeNdjson(value: unknown): Uint8Array {
  return ndjsonEncoder.encode(`${JSON.stringify(value)}\n`)
}

/**
 * The run resource, its bounded fields ahead of `output` and `blockOutputs`: a reader that keeps
 * only the head of an oversized response (an agent's output window) still sees the status, the
 * failing block and its error, the run's notices, and the duration.
 */
function presentRun(result: ExecuteWorkflowServiceRun) {
  return {
    runId: result.executionId,
    workflowId: result.workflowId,
    status: result.status,
    error: presentV2RunError(result.error, result.rerunFromBlockId),
    ...(result.notices?.length ? { notices: result.notices } : {}),
    startedAt: result.startedAt,
    endedAt: result.endedAt,
    durationMs: result.durationMs,
    executionTimeoutSeconds: executionTimeoutSeconds(result.executionTimeoutMs),
    sideEffects: result.sideEffects,
    overrides: result.overrides,
    output: result.output ?? null,
    blockOutputs: result.blockOutputs ?? null,
    paused: presentV2RunPause(result.paused),
  }
}

/** Where a run that continues past its response is followed: the v2 runs resource. */
function runReceipt(workflowId: string, runId: string, executionTimeoutMs: number) {
  return {
    runId,
    statusUrl: `${getBaseUrl()}/api/v2/workflows/${workflowId}/runs/${runId}`,
    executionTimeoutSeconds: executionTimeoutSeconds(executionTimeoutMs),
  }
}

/** A run that may outlive its response: past `afterMs` (never, when null) only its receipt is sent. */
interface RunDetachment {
  afterMs: number | null
  receipt: ReturnType<typeof runReceipt>
}

function terminalRunResponse(result: ExecuteWorkflowServiceTerminalResult): Response {
  if (!result.ok) return serviceFailureResponse(result.failure)
  if (result.aborted === 'client') {
    return v2Error('CLIENT_CLOSED_REQUEST', 'Client cancelled request', {
      details: { runId: result.executionId },
    })
  }
  return v2Data(presentRun(result), {
    headers: { [V2_WORKFLOW_RUN_ID_HEADER]: result.executionId },
  })
}

/**
 * The run's result, or null once it may detach: `afterMs` has passed (never, when null)
 * and the run can be found by its id, so the receipt handed out always resolves. The run
 * itself is never cancelled here.
 */
async function settledBeforeDetach(
  run: ExecuteWorkflowServicePendingRun,
  afterMs: number | null
): Promise<ExecuteWorkflowServiceTerminalResult | null> {
  if (afterMs === null) return run.pending
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), afterMs)
  })
  try {
    const settled = await Promise.race([run.pending, deadline])
    if (settled) return settled
  } finally {
    clearTimeout(timer)
  }
  return Promise.race([run.pending, run.logged.then(() => null)])
}

/**
 * Presents an ordinary synchronous run as heartbeat-delimited NDJSON. The
 * execution promise is the same one used by the JSON path; only its response
 * framing changes, so draft selection and cancellation keep their
 * existing semantics. A detachable run ends the stream with a `detached` frame
 * carrying its receipt once the wait elapses, and a reader that goes away
 * leaves it running instead of cancelling it.
 */
function streamPendingRun(
  pendingRun: ExecuteWorkflowServicePendingRun,
  requestId: string,
  onSettled: () => void,
  detachment?: RunDetachment
): Response {
  let closed = false
  let heartbeatId: ReturnType<typeof setInterval> | undefined
  const stopTimers = () => {
    clearInterval(heartbeatId)
    heartbeatId = undefined
  }
  const abandon = () => {
    if (closed) return
    closed = true
    stopTimers()
    if (!detachment) pendingRun.cancel()
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: unknown): boolean => {
        if (closed) return false
        try {
          controller.enqueue(encodeNdjson(event))
          return true
        } catch {
          abandon()
          return false
        }
      }
      const finish = () => {
        if (closed) return
        closed = true
        stopTimers()
        controller.close()
      }

      if (send({ type: 'heartbeat', timestamp: new Date().toISOString() })) {
        heartbeatId = setInterval(() => {
          send({ type: 'heartbeat', timestamp: new Date().toISOString() })
        }, WORKFLOW_RESULT_HEARTBEAT_INTERVAL_MS)
        if (detachment) {
          const { receipt } = detachment
          void settledBeforeDetach(pendingRun, detachment.afterMs).then(
            (settled) => {
              if (settled) return
              send({ type: 'detached', data: receipt })
              finish()
            },
            () => {}
          )
        }
      }

      void pendingRun.pending
        .then((result) => {
          if (!result.ok) {
            send({
              type: 'error',
              error: result.failure.message,
              code: result.failure.code,
              status: result.failure.statusCode,
            })
            return
          }
          if (result.aborted === 'client') {
            send({
              type: 'error',
              error: 'Client cancelled request',
              code: 'CLIENT_CLOSED_REQUEST',
              status: 499,
            })
            return
          }
          send({ type: 'final', data: presentRun(result) })
        })
        .catch((error) => {
          logger.error('v2 execute result stream failed', {
            requestId,
            error: getErrorMessage(error, 'Unknown error'),
          })
          send({ type: 'error', error: 'Internal server error', status: 500 })
        })
        .finally(() => {
          stopTimers()
          onSettled()
          finish()
        })
    },
    cancel() {
      abandon()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': `${WORKFLOW_RESULT_STREAM_CONTENT_TYPE}; charset=utf-8`,
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Vary: 'Accept',
      [V2_WORKFLOW_RUN_ID_HEADER]: pendingRun.executionId,
    },
  })
}

/**
 * Path parameters read straight from the Next context, typed from the contract
 * rather than restated inline.
 *
 * This route keeps raw `withRouteHandler` because it owns a pre-parse lifecycle
 * the declarative builders do not model — optional (anonymous public-API) auth,
 * a call-chain guard, a capacity ticket, and an SSE passthrough response — so it
 * must know the workflow id before `parseRequest` reads the body. Deriving the
 * shape from `v2ExecuteWorkflowContract` keeps that early read on the
 * type-checked edge: renaming the dynamic segment (and with it the contract's
 * param) fails to compile here instead of silently yielding `undefined`.
 * `parseRequest` still re-validates the same values below.
 */
type V2ExecuteWorkflowRouteContext = {
  params: Promise<ContractParamsInput<typeof v2ExecuteWorkflowContract>>
}

/**
 * POST /api/v2/workflows/[workflowId]/execute — syntactic sugar over
 * {@link executeWorkflowService}.
 *
 * - Auth: `X-API-Key` (personal/workspace) or the anonymous public-API path for
 *   workflows deployed with `isPublicApi` (actor = owner; sync/stream only).
 * - `run: { source: 'deployment', version }` runs that deployment version under
 *   the write-role `workflows.execute_version` operation; keyed callers only.
 * - `async: true` (body flag — v2 has no mode headers) → 202
 *   `{ data: { runId, statusUrl } }`; poll the v2 runs resource.
 * - `stream: true` → SSE passthrough (no `{data}` envelope on event frames).
 * - Sync → 200 run resource with the status enum and structured error. A caller
 *   that accepts `application/x-ndjson` receives heartbeat frames followed by
 *   the same resource in a `final` frame;
 *   an in-band run failure is `status: 'failed'`, never an HTTP error. A
 *   Response block's declared payload stays inside `output` — v2 never lets a
 *   workflow author control response status or headers on this origin.
 * - Rate limiting: keyed requests consume the shared request-rate bucket;
 *   execution preprocessing separately enforces the `sync`/`async` execution
 *   bucket, quota, billing, and concurrency checks.
 */
export const POST = withRouteHandler(
  async (req: NextRequest, context: V2ExecuteWorkflowRouteContext) => {
    const requestId = generateRequestId()
    const { workflowId } = await context.params

    let publicApiUserId: string | undefined
    let isPublicApiAccess = false
    let apiKeyPrincipal: Principal | undefined

    const admission = await admitOptionalV2Request(
      req,
      workflowOperations.execute,
      v2ApiKeyAuth,
      v2RateLimits.publicApi,
      executeWorkflowOperation
    )
    if (!admission.success) return admission.response

    /**
     * Workflow-recursion guard. Mirrors the internal execute route: reject an
     * incoming chain that is already at the depth limit, then append this
     * workflow so the chain keeps growing across hops instead of resetting.
     */
    const incomingCallChain = parseCallChain(req.headers.get(SIM_VIA_HEADER))
    const callChainError = validateCallChain(incomingCallChain)
    if (callChainError) {
      logger.warn('Call chain rejected', { workflowId, error: callChainError })
      return v2Error('CONFLICT', callChainError, { details: { code: 'CALL_CHAIN_DEPTH_EXCEEDED' } })
    }
    const callChain = buildNextCallChain(incomingCallChain, workflowId)

    if (admission.auth) {
      apiKeyPrincipal = admission.auth.principal
    } else {
      const [wf] = await db
        .select({
          isPublicApi: workflowTable.isPublicApi,
          isDeployed: workflowTable.isDeployed,
          workspaceId: workflowTable.workspaceId,
        })
        .from(workflowTable)
        .where(eq(workflowTable.id, workflowId))
        .limit(1)

      if (!wf?.isPublicApi || !wf.isDeployed || !wf.workspaceId) {
        return v2Error('UNAUTHORIZED', 'Unauthorized')
      }
      /**
       * An anonymous public-API call has no caller, so it acts as the workspace
       * billing account — the identity preprocessing elects for exactly this
       * case. The workflow owner is only the personal-variable fallback, and a
       * public run resolves no personal variables at all, so gating on the
       * owner's governance config and workspace read would fail a public
       * endpoint the moment that stored pointer's access lapsed.
       */
      const billedAccountUserId = await getWorkspaceBilledAccountUserId(wf.workspaceId)
      if (!billedAccountUserId) {
        return v2Error('UNAUTHORIZED', 'Unauthorized')
      }
      try {
        await validatePublicApiAllowed(NO_PERSON, wf.workspaceId)
      } catch (err) {
        if (err instanceof PublicApiNotAllowedError) {
          return v2Error('UNAUTHORIZED', 'Unauthorized')
        }
        throw err
      }
      publicApiUserId = billedAccountUserId
      isPublicApiAccess = true
    }

    const ticket = tryAdmit()
    if (!ticket) {
      return v2Error('RATE_LIMITED', 'Server is at capacity. Please retry shortly.', {
        headers: {
          'Retry-After': ADMISSION_ERROR_DESCRIPTOR.GATE_CAPACITY.retryAfterSeconds.toString(),
        },
      })
    }

    let ticketTransferred = false
    try {
      const parsed = await parseRequest(v2ExecuteWorkflowContract, req, context, {
        ...V2_PARSE_DEFAULTS,
        // The defaults' shared entry takes no arguments, so it can only answer 400.
        // This route publishes 415, and only a caller still holding the request can
        // install the media-type-aware form — see V2_PARSE_DEFAULTS' own TSDoc.
        invalidJsonResponse: () => v2InvalidBodyResponse(req),
        maxBodyBytes: 10 * 1024 * 1024,
      })
      if (!parsed.success) return parsed.response
      const body = parsed.data.body
      const draftRun = body.run?.source === 'draft' ? body.run : undefined
      const pinnedVersion = body.run?.source === 'deployment' ? body.run.version : undefined

      if (draftRun && !apiKeyPrincipal) {
        return v2Error(
          'UNAUTHORIZED',
          'A draft run requires an OAuth access token or personal API key'
        )
      }
      if (draftRun && body.async) {
        return v2Error('BAD_REQUEST', 'A draft run does not support async mode')
      }
      if (
        draftRun?.entry?.type === 'trigger' &&
        draftRun.entry.sample === true &&
        body.input !== undefined
      ) {
        return v2Error('BAD_REQUEST', 'input and run.entry.sample cannot be combined')
      }
      if (pinnedVersion !== undefined && isPublicApiAccess) {
        return v2Error('BAD_REQUEST', 'run.version requires an OAuth access token or API key')
      }

      const detachable = body.waitTimeoutSeconds !== undefined
      if (detachable && (body.async || body.stream)) {
        return v2Error('BAD_REQUEST', 'waitTimeoutSeconds cannot be combined with async or stream')
      }
      if (detachable && isPublicApiAccess) {
        return v2Error(
          'BAD_REQUEST',
          'waitTimeoutSeconds requires an OAuth access token or API key'
        )
      }

      if (body.async && isPublicApiAccess) {
        return v2Error('BAD_REQUEST', 'Async execution requires an OAuth access token or API key')
      }
      if (body.async && body.stream) {
        return v2Error('BAD_REQUEST', 'async and stream cannot be combined')
      }
      if (body.executionTimeoutSeconds !== undefined && !body.async && !detachable) {
        return v2Error(
          'BAD_REQUEST',
          'executionTimeoutSeconds is supported only for async execution or with waitTimeoutSeconds'
        )
      }
      if (
        body.async &&
        (body.selectedOutputs?.length ||
          body.includeThinking ||
          body.includeToolCalls ||
          body.includeFileBase64 !== undefined ||
          body.base64MaxBytes !== undefined)
      ) {
        return v2Error(
          'BAD_REQUEST',
          'Async execution does not support streaming or output-shaping options'
        )
      }
      const hasAgentStreamOptions = hasAgentStreamPolicy({
        includeThinking: body.includeThinking,
        includeToolCalls: body.includeToolCalls,
      })
      if (hasAgentStreamOptions && !body.stream) {
        return v2Error('BAD_REQUEST', 'includeThinking and includeToolCalls require stream: true')
      }
      if (hasAgentStreamOptions && !clientAcceptsAgentStreamProtocol(req.headers)) {
        return v2Error(
          'BAD_REQUEST',
          `includeThinking and includeToolCalls require the ${AGENT_STREAM_PROTOCOL_HEADER_LABEL}: ${AGENT_STREAM_PROTOCOL_V1} request header, which declares that the client understands agent-event frames.`
        )
      }

      const resultStream = !body.async && !body.stream && wantsResultStream(req)
      const syncMode = resultStream || detachable ? 'sync-result-stream' : 'sync'
      const detachAfterMs = body.waitTimeoutSeconds ? body.waitTimeoutSeconds * 1000 : null

      /** Caller-supplied run IDs are a keyed-caller feature; anonymous callers must not probe the claim table. */
      let requestedExecutionId: string | undefined
      const runIdHeader = parsed.data.headers['x-run-id']
      if (runIdHeader !== undefined && !isPublicApiAccess) {
        requestedExecutionId = runIdHeader
      }

      let result: ExecuteWorkflowServiceResult
      if (apiKeyPrincipal) {
        const commonInput = {
          workflowId,
          requestId,
          executionId: requestedExecutionId,
          includeFileBase64: body.includeFileBase64,
          base64MaxBytes: body.base64MaxBytes,
          selectedOutputs: body.selectedOutputs,
          requestedTimeoutSeconds: body.executionTimeoutSeconds,
          abortSignal: detachable ? undefined : req.signal,
          detachable,
          requestHeaders: req.headers,
          includeThinking: body.includeThinking,
          includeToolCalls: body.includeToolCalls,
          callChain,
        }
        if (draftRun?.entry?.type === 'block') {
          result = await executeManualWorkflowFromBlockOperation.execute({
            principal: apiKeyPrincipal,
            input: {
              ...commonInput,
              input: body.input,
              mode: body.stream ? 'stream' : syncMode,
              blockId: draftRun.entry.blockId,
              sourceRunId: draftRun.entry.sourceRunId,
              stopAfterBlockId: draftRun.stopAfterBlockId,
              dry: draftRun.dry,
              allow: draftRun.allow,
              mocks: draftRun.mocks,
              mocksFrom: draftRun.mocksFrom,
            },
            request: req,
          })
        } else if (draftRun) {
          result = await executeManualWorkflowOperation.execute({
            principal: apiKeyPrincipal,
            input: {
              ...commonInput,
              input: body.input,
              mode: body.stream ? 'stream' : syncMode,
              triggerBlockId: draftRun.entry?.blockId,
              sample: draftRun.entry?.sample === true,
              stopAfterBlockId: draftRun.stopAfterBlockId,
              dry: draftRun.dry,
              allow: draftRun.allow,
              mocks: draftRun.mocks,
              mocksFrom: draftRun.mocksFrom,
            },
            request: req,
          })
        } else if (pinnedVersion !== undefined) {
          result = await executeWorkflowVersionOperation.execute({
            principal: apiKeyPrincipal,
            input: {
              ...commonInput,
              input: body.input ?? {},
              mode: body.async ? 'async' : body.stream ? 'stream' : syncMode,
              version: pinnedVersion,
            },
            request: req,
          })
        } else {
          result = await executeWorkflowOperation.execute({
            principal: apiKeyPrincipal,
            input: {
              ...commonInput,
              input: body.input ?? {},
              mode: body.async ? 'async' : body.stream ? 'stream' : syncMode,
            },
            request: req,
          })
        }
      } else {
        if (!publicApiUserId) {
          throw new Error('Public workflow execution is missing its workspace billing account')
        }
        const workflowAuthorization = await authorizeWorkflowByWorkspacePermission({
          workflowId,
          userId: publicApiUserId,
          action: 'read',
        })
        if (!workflowAuthorization.allowed || !workflowAuthorization.workflow) {
          if (workflowAuthorization.status === 404) {
            return v2Error('NOT_FOUND', 'Workflow not found')
          }
          if (workflowAuthorization.status === 403) {
            return v2Error('FORBIDDEN', 'Insufficient workspace permissions', {
              details: { code: 'INSUFFICIENT_WORKSPACE_ROLE' satisfies ForbiddenDetailCode },
            })
          }
          throw new Error(
            `Unexpected workflow authorization status: ${workflowAuthorization.status}`
          )
        }
        if (!workflowAuthorization.workflow.workspaceId) {
          throw new Error(`Workflow ${workflowId} has no workspace`)
        }
        result = await executeWorkflowService({
          workflowId,
          principal: {
            kind: 'system',
            serviceId: 'public_api',
            workspaceId: workflowAuthorization.workflow.workspaceId,
            workflowId,
          },
          userId: publicApiUserId,
          isPublicApiAccess,
          input: body.input ?? {},
          triggerType: 'api',
          requestId,
          workflowRecord: workflowAuthorization.workflow,
          includeFileBase64: body.includeFileBase64,
          base64MaxBytes: body.base64MaxBytes,
          selectedOutputs: body.selectedOutputs,
          rateLimitCounter: 'sync',
          abortSignal: req.signal,
          mode: body.stream ? 'stream' : resultStream ? 'sync-result-stream' : 'sync',
          requestHeaders: req.headers,
          includeThinking: body.includeThinking,
          includeToolCalls: body.includeToolCalls,
          callChain,
        })
      }

      if (!result.ok) {
        return serviceFailureResponse(result.failure)
      }

      if ('pending' in result) {
        const detachment: RunDetachment | undefined = detachable
          ? {
              afterMs: detachAfterMs,
              receipt: runReceipt(workflowId, result.executionId, result.executionTimeoutMs),
            }
          : undefined
        if (resultStream) {
          const response = streamPendingRun(result, requestId, ticket.release, detachment)
          ticketTransferred = true
          return response
        }
        if (!detachment) {
          throw new Error('Only a detachable run answers JSON from a pending result')
        }
        /** The ticket holds this server's capacity for as long as the run, not the response. */
        ticketTransferred = true
        void result.pending.then(ticket.release, ticket.release)
        const settled = await settledBeforeDetach(result, detachment.afterMs)
        if (settled) return terminalRunResponse(settled)
        return v2Data(detachment.receipt, {
          status: 202,
          headers: { [V2_WORKFLOW_RUN_ID_HEADER]: result.executionId },
        })
      }

      if ('stream' in result) {
        const headers = new Headers(result.stream.headers)
        headers.set(V2_WORKFLOW_RUN_ID_HEADER, result.executionId)
        return new Response(result.stream.body, {
          status: result.stream.status,
          statusText: result.stream.statusText,
          headers,
        })
      }

      if ('queued' in result) {
        return v2Data(runReceipt(workflowId, result.executionId, result.executionTimeoutMs), {
          status: 202,
          headers: { [V2_WORKFLOW_RUN_ID_HEADER]: result.executionId },
        })
      }

      return terminalRunResponse(result)
    } catch (error) {
      const classified = v2WorkflowErrorPolicies.concealWorkflowAuthorization.render(error)
      if (classified) return classified
      logger.error('v2 execute failed', {
        workflowId,
        error: getErrorMessage(error, 'Unknown error'),
      })
      return v2Error('INTERNAL_ERROR', 'Internal server error')
    } finally {
      if (!ticketTransferred) ticket.release()
    }
  },
  {
    unhandledErrorResponse: ({ error }) =>
      error instanceof V2RouteInfrastructureError
        ? v2Error('SERVICE_UNAVAILABLE', 'Service temporarily unavailable')
        : v2Error('INTERNAL_ERROR', 'Internal server error'),
  }
)
