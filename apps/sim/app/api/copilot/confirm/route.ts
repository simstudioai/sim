import type { Span } from '@opentelemetry/api'
import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { isPlainRecord, toRecord } from '@sim/utils/object'
import { type NextRequest, NextResponse } from 'next/server'
import { copilotConfirmContract } from '@/lib/api/contracts/copilot'
import { parseRequest, validationErrorResponse } from '@/lib/api/server'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { recordChatViewDesktopResult } from '@/lib/desktop/application/call-audit'
import {
  ASYNC_TOOL_CONFIRMATION_STATUS,
  ASYNC_TOOL_STATUS,
  type AsyncCompletionData,
  type AsyncConfirmationStatus,
  type AsyncTerminalStatus,
  DESKTOP_TOOL_CLAIM_OWNER,
  getTerminalConfirmationStatus,
  isDeliveredAsyncStatus,
  isTerminalAsyncStatus,
  isWorkflowToolExecutionClaimable,
} from '@/lib/mothership/async-runs/lifecycle'
import {
  getAsyncToolCall,
  getClaimedWorkflowExecutionId,
  getRunSegment,
} from '@/lib/mothership/async-runs/repository'
import { CopilotConfirmOutcome } from '@/lib/mothership/observability/trace-attribute-values'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import {
  authenticateCopilotRequestSessionOnly,
  createInternalServerErrorResponse,
  createNotFoundResponse,
  createRequestTracker,
  createUnauthorizedResponse,
} from '@/lib/mothership/request/http'
import { withIncomingWorkerSpan } from '@/lib/mothership/request/otel'
import { sealClientToolSettlement } from '@/lib/mothership/request/tools/client-completion-seal.server'
import {
  clientToolCompletionMessage,
  type ClientToolSettlementGuard,
  durableClientToolStatus,
  settleClientToolCall,
} from '@/lib/mothership/request/tools/client-settlement.server'
import { isWorkflowToolName } from '@/lib/mothership/tools/client-executed-tools'
import {
  getDesktopToolClaimOwner,
  isBackgroundDesktopToolCall,
  isDesktopToolCall,
  isNativeDesktopTool,
} from '@/lib/mothership/tools/desktop-tools'
import {
  createStructuralWorkflowToolCompletionData,
  getWorkflowToolCompletionExecutionId,
  getWorkflowToolCompletionMessage,
  getWorkflowToolLaunchError,
  resolveWorkflowToolTargetId,
  WORKFLOW_EXECUTION_BUSY,
  type WorkflowToolLaunchError,
} from '@/lib/mothership/tools/workflow-tools'
import { getTrustedWorkflowToolExecution } from '@/lib/workflows/executor/execution-state'

const logger = createLogger('CopilotConfirmAPI')
const NATIVE_HANDOFF_INTERRUPTED_MESSAGE =
  'The desktop action was interrupted during handoff. Its outcome is unknown; do not retry it automatically.'

type ToolCallStatusUpdateOutcome = 'updated' | 'conflict' | 'failed'

function createConfirmationResponse(
  toolCallId: string,
  status: AsyncConfirmationStatus,
  message: string,
  { alreadySettled = false }: { alreadySettled?: boolean } = {}
): NextResponse {
  return NextResponse.json({
    success: true,
    message,
    toolCallId,
    status,
    ...(alreadySettled ? { alreadySettled: true } : {}),
  })
}

/**
 * A result for a call that is already settled — a retried delivery, or one that lost to the server
 * settling the call first (Stop, a fast "not started" failure) — answers with the stored outcome.
 * Nothing is written or published again, and the reporter stops retrying.
 */
function acknowledgeSettledToolCall(
  span: Span,
  toolCallId: string,
  storedStatus: AsyncTerminalStatus
): NextResponse {
  const settledStatus = getTerminalConfirmationStatus(storedStatus)
  span.setAttributes({
    [TraceAttr.ToolConfirmationStatus]: settledStatus,
    [TraceAttr.CopilotConfirmOutcome]: CopilotConfirmOutcome.Delivered,
  })
  return createConfirmationResponse(toolCallId, settledStatus, 'Tool call was already settled', {
    alreadySettled: true,
  })
}

/**
 * A workflow result for a call that is already settled — a retried delivery, or one that lost to
 * the server recording the execution's outcome first — answers with the stored outcome when it is
 * for the same execution. Nothing is written or published again.
 */
function acknowledgeSettledWorkflowToolCall(
  span: Span,
  toolCallId: string,
  settledStatus: AsyncTerminalStatus,
  settledResult: unknown,
  submittedExecutionId: string | undefined
): NextResponse {
  const executionId = getWorkflowToolCompletionExecutionId(settledResult)
  if (executionId && submittedExecutionId !== undefined && submittedExecutionId !== executionId) {
    span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.ToolCallNotFound)
    return createNotFoundResponse('Completed workflow execution not found')
  }

  const terminalStatus = getTerminalConfirmationStatus(settledStatus)
  span.setAttributes({
    [TraceAttr.ToolConfirmationStatus]: terminalStatus,
    [TraceAttr.CopilotConfirmOutcome]: CopilotConfirmOutcome.Delivered,
  })
  return createConfirmationResponse(
    toolCallId,
    terminalStatus,
    getWorkflowToolCompletionMessage(terminalStatus)
  )
}

/**
 * A desktop call this report may not settle: the desktop app holds it under its claim (or a
 * report raced that claim and lost), so only the claim's own result settles it. Final, not
 * retryable: the reporter stops.
 */
function heldByAnotherReporterResponse(): NextResponse {
  return NextResponse.json(
    { error: 'The desktop app holds this tool call; only its own result settles it' },
    { status: 409 }
  )
}

/** Atomically finalize or detach a client tool before publishing its wakeup event. */
async function updateToolCallStatus(
  existing: NonNullable<Awaited<ReturnType<typeof getAsyncToolCall>>>,
  status: AsyncConfirmationStatus,
  message?: string,
  data?: AsyncCompletionData,
  options: { executionId?: string; guard?: ClientToolSettlementGuard } = {}
): Promise<ToolCallStatusUpdateOutcome> {
  const toolCallId = existing.toolCallId
  try {
    return await settleClientToolCall({
      toolCallId,
      status,
      message: message ?? '',
      data,
      executionId: options.executionId,
      guard: options.guard ?? { kind: 'open' },
    })
  } catch (error) {
    logger.error('Failed to update tool call status', {
      toolCallId,
      status,
      error: toError(error).message,
    })
    return 'failed'
  }
}

// POST /api/copilot/confirm — delivery path for client-executed tool
// results. Correlate via `toolCallId` when the awaiting chat stream
// stalls.
export const POST = withRouteHandler((req: NextRequest) => {
  const tracker = createRequestTracker()

  return withIncomingWorkerSpan(
    req.headers,
    TraceSpan.CopilotConfirmToolResult,
    { [TraceAttr.RequestId]: tracker.requestId },
    async (span) => {
      try {
        const { userId: authenticatedUserId, isAuthenticated } =
          await authenticateCopilotRequestSessionOnly()

        if (!isAuthenticated || !authenticatedUserId) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.Unauthorized)
          return createUnauthorizedResponse()
        }

        const parsed = await parseRequest(
          copilotConfirmContract,
          req,
          {},
          {
            validationErrorResponse: (error) => {
              span.setAttribute(
                TraceAttr.CopilotConfirmOutcome,
                CopilotConfirmOutcome.ValidationError
              )
              return validationErrorResponse(
                error,
                `Invalid request data: ${error.issues.map((e) => e.message).join(', ')}`
              )
            },
          }
        )
        if (!parsed.success) return parsed.response
        const {
          toolCallId,
          executionId: submittedExecutionId,
          status,
          message,
          data,
        } = parsed.data.body
        span.setAttributes({
          [TraceAttr.ToolCallId]: toolCallId,
          [TraceAttr.ToolConfirmationStatus]: status,
          [TraceAttr.UserId]: authenticatedUserId,
        })

        const existing = await getAsyncToolCall(toolCallId).catch((err) => {
          logger.warn('Failed to fetch async tool call', {
            toolCallId,
            error: getErrorMessage(err),
          })
          return null
        })

        if (!existing) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.ToolCallNotFound)
          return createNotFoundResponse('Tool call not found')
        }
        if (existing.toolName) span.setAttribute(TraceAttr.ToolName, existing.toolName)
        if (existing.runId) span.setAttribute(TraceAttr.RunId, existing.runId)

        const run = await getRunSegment(existing.runId).catch((err) => {
          logger.warn('Failed to fetch run segment', {
            runId: existing.runId,
            error: getErrorMessage(err),
          })
          return null
        })
        if (!run) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.RunNotFound)
          return createNotFoundResponse('Tool call run not found')
        }
        if (run.userId !== authenticatedUserId) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.Forbidden)
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }

        if (
          run.desktopDeviceId &&
          isBackgroundDesktopToolCall(existing.toolName, toRecord(existing.args))
        ) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.Forbidden)
          return NextResponse.json(
            {
              error:
                "This chat's desktop actions report through the desktop app's background executor",
            },
            { status: 409 }
          )
        }

        const isWorkflowTool = isWorkflowToolName(existing.toolName || '')
        const workflowId = isWorkflowTool
          ? resolveWorkflowToolTargetId(existing.args, run.workflowId)
          : undefined

        if (isWorkflowTool && isTerminalAsyncStatus(existing.status)) {
          return acknowledgeSettledWorkflowToolCall(
            span,
            toolCallId,
            existing.status,
            existing.result,
            submittedExecutionId
          )
        }

        if (isWorkflowTool && isDeliveredAsyncStatus(existing.status)) {
          const claimedExecutionId = getClaimedWorkflowExecutionId(existing.claimedBy)
          if (
            claimedExecutionId &&
            submittedExecutionId !== undefined &&
            submittedExecutionId !== claimedExecutionId
          ) {
            span.setAttribute(
              TraceAttr.CopilotConfirmOutcome,
              CopilotConfirmOutcome.ToolCallNotFound
            )
            return createNotFoundResponse('Bound workflow tool call not found')
          }

          span.setAttributes({
            [TraceAttr.ToolConfirmationStatus]: ASYNC_TOOL_CONFIRMATION_STATUS.background,
            [TraceAttr.CopilotConfirmOutcome]: CopilotConfirmOutcome.Delivered,
          })
          return createConfirmationResponse(
            toolCallId,
            ASYNC_TOOL_CONFIRMATION_STATUS.background,
            getWorkflowToolCompletionMessage(ASYNC_TOOL_CONFIRMATION_STATUS.background)
          )
        }

        if (!isWorkflowTool && isTerminalAsyncStatus(existing.status)) {
          return acknowledgeSettledToolCall(span, toolCallId, existing.status)
        }

        const isErrorOrCancelledOutcome =
          status === ASYNC_TOOL_CONFIRMATION_STATUS.error ||
          status === ASYNC_TOOL_CONFIRMATION_STATUS.cancelled
        const isNativeClientTool = isNativeDesktopTool(existing.toolName)
        const nativeClaimOwner = getDesktopToolClaimOwner(existing.toolName)
        const isPreclaimNativeTerminalOutcome =
          nativeClaimOwner !== undefined &&
          existing.status === ASYNC_TOOL_STATUS.pending &&
          isErrorOrCancelledOutcome
        const isIndeterminateNativeExit =
          isPreclaimNativeTerminalOutcome &&
          status === ASYNC_TOOL_CONFIRMATION_STATUS.error &&
          isPlainRecord(data) &&
          data.outcomeUnknown === true &&
          data.doNotRetry === true
        const isMutableClientToolCall = isWorkflowTool
          ? isWorkflowToolExecutionClaimable(existing.status, existing.permissionDecision)
          : existing.status === ASYNC_TOOL_STATUS.running || isPreclaimNativeTerminalOutcome
        if (isNativeClientTool && !isMutableClientToolCall) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.ToolCallNotFound)
          return heldByAnotherReporterResponse()
        }
        if (isWorkflowTool && !isMutableClientToolCall) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.ToolCallNotFound)
          return createNotFoundResponse('Running client tool call not found')
        }
        // A reporter that says the call never started (a stale replay, a closed view) cannot speak
        // for a call the desktop claimed: only the claim's own result may settle it.
        if (
          isNativeClientTool &&
          isPlainRecord(data) &&
          data.notStarted === true &&
          existing.status !== ASYNC_TOOL_STATUS.pending
        ) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.ToolCallNotFound)
          return heldByAnotherReporterResponse()
        }

        if (
          existing.toolName === 'computer' &&
          (status === ASYNC_TOOL_CONFIRMATION_STATUS.background ||
            (existing.status === ASYNC_TOOL_STATUS.running &&
              existing.claimedBy !== DESKTOP_TOOL_CLAIM_OWNER.computer))
        ) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.ToolCallNotFound)
          return createNotFoundResponse('Claimed computer tool call not found')
        }

        let effectiveStatus = status
        let executionId = submittedExecutionId
        let launchError: WorkflowToolLaunchError | undefined

        if (isWorkflowTool) {
          const claimedExecutionId = getClaimedWorkflowExecutionId(existing.claimedBy)
          const hasForeignClaim =
            existing.claimedBy !== null && existing.claimedBy !== undefined && !claimedExecutionId

          if (
            hasForeignClaim ||
            (claimedExecutionId &&
              submittedExecutionId !== undefined &&
              submittedExecutionId !== claimedExecutionId)
          ) {
            span.setAttribute(
              TraceAttr.CopilotConfirmOutcome,
              CopilotConfirmOutcome.ToolCallNotFound
            )
            return createNotFoundResponse('Bound workflow tool call not found')
          }

          const candidateExecutionId = claimedExecutionId ?? submittedExecutionId
          const trustedExecution =
            status !== ASYNC_TOOL_CONFIRMATION_STATUS.background &&
            candidateExecutionId &&
            workflowId
              ? await getTrustedWorkflowToolExecution(candidateExecutionId, workflowId, toolCallId)
              : null

          if (claimedExecutionId) {
            executionId = claimedExecutionId
            if (status !== ASYNC_TOOL_CONFIRMATION_STATUS.background) {
              if (trustedExecution) {
                effectiveStatus = getTerminalConfirmationStatus(trustedExecution.status)
              } else if (!isErrorOrCancelledOutcome) {
                span.setAttribute(
                  TraceAttr.CopilotConfirmOutcome,
                  CopilotConfirmOutcome.ToolCallNotFound
                )
                return createNotFoundResponse('Completed workflow execution not found')
              }
            }
          } else if (status === ASYNC_TOOL_CONFIRMATION_STATUS.background) {
            executionId = submittedExecutionId
          } else if (trustedExecution) {
            executionId = trustedExecution.executionId
            effectiveStatus = getTerminalConfirmationStatus(trustedExecution.status)
          } else if (!isErrorOrCancelledOutcome) {
            effectiveStatus = ASYNC_TOOL_CONFIRMATION_STATUS.error
            executionId = undefined
          } else {
            executionId = undefined
          }

          if (
            effectiveStatus === ASYNC_TOOL_CONFIRMATION_STATUS.error &&
            executionId === undefined
          ) {
            const submittedError = getWorkflowToolLaunchError(data)
            if (
              submittedError?.code === WORKFLOW_EXECUTION_BUSY.code ||
              (existing.toolName === 'run_workflow' &&
                isPlainRecord(existing.args) &&
                existing.args.async === true)
            )
              launchError = submittedError
          }
        }

        span.setAttribute(TraceAttr.ToolConfirmationStatus, effectiveStatus)
        const projected = isWorkflowTool
          ? {
              message: launchError?.message ?? getWorkflowToolCompletionMessage(effectiveStatus),
              data: createStructuralWorkflowToolCompletionData(
                effectiveStatus,
                workflowId,
                executionId,
                launchError
              ),
            }
          : {
              message: clientToolCompletionMessage(status),
              data: await sealClientToolSettlement(existing.result, {
                toolCallId,
                runId: existing.runId,
                userId: authenticatedUserId,
                ...(isIndeterminateNativeExit
                  ? {
                      message: NATIVE_HANDOFF_INTERRUPTED_MESSAGE,
                      data: {
                        error: NATIVE_HANDOFF_INTERRUPTED_MESSAGE,
                        outcomeUnknown: true,
                        doNotRetry: true,
                      },
                    }
                  : {
                      ...(message !== undefined ? { message } : {}),
                      ...(data !== undefined ? { data } : {}),
                    }),
              }),
            }

        const updateOutcome = await updateToolCallStatus(
          existing,
          effectiveStatus,
          projected.message,
          projected.data,
          {
            ...(isWorkflowTool && executionId ? { executionId } : {}),
            ...(isPreclaimNativeTerminalOutcome
              ? { guard: { kind: 'pending' } as const }
              : existing.toolName === 'computer'
                ? {
                    guard: {
                      kind: 'claimed',
                      claimedBy: DESKTOP_TOOL_CLAIM_OWNER.computer,
                    } as const,
                  }
                : {}),
          }
        )

        const reconciledOutcome =
          updateOutcome === 'conflict' && isIndeterminateNativeExit && nativeClaimOwner
            ? await updateToolCallStatus(
                existing,
                ASYNC_TOOL_CONFIRMATION_STATUS.error,
                projected.message,
                projected.data,
                { guard: { kind: 'claimed', claimedBy: nativeClaimOwner } }
              )
            : updateOutcome

        if (reconciledOutcome === 'conflict') {
          const settled = await getAsyncToolCall(toolCallId).catch(() => null)
          if (settled && isTerminalAsyncStatus(settled.status)) {
            return isWorkflowTool
              ? acknowledgeSettledWorkflowToolCall(
                  span,
                  toolCallId,
                  settled.status,
                  settled.result,
                  submittedExecutionId
                )
              : acknowledgeSettledToolCall(span, toolCallId, settled.status)
          }
        }

        if (reconciledOutcome === 'conflict' && isPreclaimNativeTerminalOutcome) {
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.ToolCallNotFound)
          return heldByAnotherReporterResponse()
        }

        if (reconciledOutcome !== 'updated') {
          logger.error('Failed to update tool call status', {
            requestId: tracker.requestId,
            userId: authenticatedUserId,
            toolCallId,
            status: effectiveStatus,
            internalStatus: effectiveStatus,
            completionMessage: projected.message,
          })
          span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.UpdateFailed)
          // DB write failed — 500, not 400. 400 is a client-shape error.
          return createInternalServerErrorResponse('Failed to update tool call status')
        }

        /** A pending call that settled was never started, so the desktop did nothing to record. */
        const neverStarted =
          existing.status === ASYNC_TOOL_STATUS.pending && updateOutcome === 'updated'
        if (
          effectiveStatus !== ASYNC_TOOL_CONFIRMATION_STATUS.background &&
          !neverStarted &&
          isDesktopToolCall(existing.toolName, toRecord(existing.args))
        ) {
          recordChatViewDesktopResult(
            { toolCallId, toolName: existing.toolName, run },
            durableClientToolStatus(effectiveStatus)
          )
        }

        span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.Delivered)
        return createConfirmationResponse(
          toolCallId,
          effectiveStatus,
          projected.message || `Tool call ${toolCallId} has been ${effectiveStatus.toLowerCase()}`
        )
      } catch (error) {
        const duration = tracker.getDuration()

        logger.error('Unexpected error:', {
          requestId: tracker.requestId,
          duration,
          error: getErrorMessage(error, 'Unknown error'),
          stack: error instanceof Error ? error.stack : undefined,
        })

        span.setAttribute(TraceAttr.CopilotConfirmOutcome, CopilotConfirmOutcome.InternalError)
        return createInternalServerErrorResponse(getErrorMessage(error, 'Internal server error'))
      }
    }
  )
})
