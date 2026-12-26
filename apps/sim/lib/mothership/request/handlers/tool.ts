import type { AssistantActionBinding } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { prepareOrganizationAssistantAction } from '@/lib/assistant-actions/application/admission'
import { resolveAssistantActionBinding } from '@/lib/assistant-actions/binding'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import { asOrchestrationError, OrchestrationError } from '@/lib/core/orchestration/types'
import { withinDeadline } from '@/lib/core/utils/deadline'
import { isCustomMcpToolId } from '@/lib/credential-groups/managed-mcp-connectors'
import { ringDesktopInbox } from '@/lib/desktop/executor/doorbell'
import { getRunDesktopDeviceId } from '@/lib/desktop/executor/repository'
import { executeCopilotAssistantAction } from '@/lib/mothership/application/assistant-actions'
import { isAssistantActionTool } from '@/lib/mothership/assistant/tool-policy'
import { AsyncToolCallOwnershipError } from '@/lib/mothership/async-runs/errors'
import {
  ASYNC_TOOL_STATUS,
  type AsyncCompletionSignal,
  type AsyncTerminalCompletionSnapshot,
} from '@/lib/mothership/async-runs/lifecycle'
import { getAsyncToolCall, upsertAsyncToolCall } from '@/lib/mothership/async-runs/repository'
import { isToolAllowed } from '@/lib/mothership/chat/policy'
import {
  CLIENT_TOOL_RESULT_TIMEOUT_MS,
  COPILOT_WORKFLOW_TOOL_CLIENT_GRACE_MS,
  COPILOT_WORKFLOW_TOOL_NO_VIEWER_GRACE_MS,
  DESKTOP_TOOL_PICKUP_GRACE_MS,
  STORED_RESULT_READ_MS,
} from '@/lib/mothership/constants'
import {
  MothershipStreamV1ToolExecutor,
  MothershipStreamV1ToolOutcome,
  type MothershipStreamV1ToolResultPayload,
} from '@/lib/mothership/generated/mothership-stream-v1'
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import { withCopilotSpan } from '@/lib/mothership/request/otel'
import {
  isToolArgsDeltaStreamEvent,
  isToolCallStreamEvent,
  isToolResultStreamEvent,
  TOOL_CALL_STATUS,
  type ToolCallStreamEvent,
} from '@/lib/mothership/request/session'
import { markToolResultSeen, wasToolResultSeen } from '@/lib/mothership/request/sse-utils'
import { setTerminalToolCallState } from '@/lib/mothership/request/tool-call-state'
import { settleToolCallFailure } from '@/lib/mothership/request/tools/call-failure'
import { waitForClientToolCompletion } from '@/lib/mothership/request/tools/client'
import { sealClientToolContext } from '@/lib/mothership/request/tools/client-completion-seal.server'
import {
  capToToolDeadline,
  frameToolDeadlineAt,
  frameWorkflowWaitMs,
  toDeadlineDate,
  TOOL_DEADLINE_BEFORE_START_MESSAGE,
  TOOL_DEADLINE_EXCEEDED_MESSAGE,
  toolDeadlinePassed,
  toolStartWindowClosed,
} from '@/lib/mothership/request/tools/deadline'
import { waitForDesktopToolCall } from '@/lib/mothership/request/tools/desktop-wait'
import {
  executeToolAndReport,
  failPendingToolCall,
  failUnstartedToolCall,
  refuseToolCall,
} from '@/lib/mothership/request/tools/executor'
import {
  runGatedToolExecution,
  TOOL_AWAITING_APPROVAL_STATUS,
  toolCallNeedsApproval,
} from '@/lib/mothership/request/tools/permission'
import { waitForUserAnswer } from '@/lib/mothership/request/tools/wait-for-user'
import { raceWorkflowToolClientPickup } from '@/lib/mothership/request/tools/workflow-client-fallback'
import type {
  ExecutionContext,
  OrchestratorOptions,
  StreamEvent,
  StreamingContext,
  ToolCallState,
} from '@/lib/mothership/request/types'
import { getToolEntry, isSimExecuted } from '@/lib/mothership/tool-executor'
import { readCallActivity, readFrameActivity } from '@/lib/mothership/tools/activity'
import { isWorkflowToolName } from '@/lib/mothership/tools/client-executed-tools'
import { isToolHiddenInUi } from '@/lib/mothership/tools/client/hidden-tools'
import {
  isBackgroundDesktopToolCall,
  isClaimedOnPickup,
} from '@/lib/mothership/tools/desktop-tools'
import {
  getToolDisplayTitle,
  normalizeToolActivityDescription,
  refineStreamingCliToolName,
} from '@/lib/mothership/tools/display'
import { isUserLocalVfsToolCall } from '@/lib/mothership/tools/local-filesystem'
import { extractStreamingStringArgument } from '@/lib/mothership/tools/streaming-args'
import { resolveWorkflowToolTargetId } from '@/lib/mothership/tools/workflow-tools'
import { getBlockByToolName } from '@/blocks/registry'
import {
  abortPendingToolIfStreamDead,
  addContentBlock,
  emitSyntheticToolResult,
  ensureTerminalToolCallState,
  flushSubagentThinkingBlock,
  flushThinkingBlock,
  getScopedParentToolCallId,
  getScopedSpanIdentity,
  getToolCallUI,
  getToolResultErrorMessage,
  handleClientCompletion,
  inferToolSuccess,
  registerPendingToolPromise,
  type ToolScope,
} from './types'

/** The standard error-completion literal, built in one place (it appeared five times). */
function errorCompletion(message: string): {
  status: typeof MothershipStreamV1ToolOutcome.error
  message: string
  data: { error: string }
} {
  return { status: MothershipStreamV1ToolOutcome.error, message, data: { error: message } }
}

const logger = createLogger('CopilotToolHandler')

function applyToolDisplay(toolCall: ToolCallState | undefined): void {
  if (!toolCall?.name) return
  if (toolCall.activityDescription) {
    toolCall.displayTitle = toolCall.activityDescription
    return
  }
  // Integration rows show only the model-authored activity phrase; the trusted
  // integration branding is the icon, derived client-side from the operation
  // name (or streamed toolId) via the block registry. With no description yet,
  // fall back to the integration name so the humanized gateway name never
  // renders.
  if (toolCall.name === INTEGRATION_GATEWAY_TOOL) {
    const toolId = toolCall.params?.toolId
    const description = toolCall.params?.description
    if (typeof description === 'string' && description.trim()) {
      toolCall.displayTitle = description.trim()
      return
    }
    if (typeof toolId === 'string') {
      const integration = getBlockByToolName(toolId)
      if (integration) {
        toolCall.displayTitle = integration.name
        return
      }
    }
  }
  if (toolCall.integrationDescription) {
    toolCall.displayTitle = toolCall.integrationDescription
    return
  }
  toolCall.displayTitle = getToolDisplayTitle(
    toolCall.name,
    toolCall.params as Record<string, unknown> | undefined
  )
}

const INTEGRATION_GATEWAY_TOOL = 'call_integration_tool'

function handleToolArgsDelta(
  data: { argumentsDelta: string; toolCallId: string; toolName: string },
  context: StreamingContext
): void {
  const toolCall = context.toolCalls.get(data.toolCallId)
  if (!toolCall) return
  toolCall.streamingArgs = `${toolCall.streamingArgs ?? ''}${data.argumentsDelta}`

  // Progressive CLI title: the row upgrades from its placeholder to the specific
  // verb as soon as enough argv tokens have streamed to name it — no wait for the
  // full (possibly huge) argument payload. The activity header holds it back until
  // the model's description arrives (see `isAwaitingTitle`).
  if (toolCall.name === 'sim_cli' || toolCall.name.startsWith('cli_')) {
    const refined = refineStreamingCliToolName(toolCall.streamingArgs)
    if (refined && refined !== toolCall.name) {
      toolCall.name = refined
      applyToolDisplay(toolCall)
    }
    return
  }
  if (toolCall.name !== INTEGRATION_GATEWAY_TOOL) return

  const toolId = extractStreamingStringArgument(toolCall.streamingArgs, 'toolId')
  const description = extractStreamingStringArgument(toolCall.streamingArgs, 'description')
  if (toolId || description) {
    toolCall.params = {
      ...toolCall.params,
      ...(toolId ? { toolId } : {}),
      ...(description ? { description } : {}),
    }
    applyToolDisplay(toolCall)
  }
}

/**
 * The model first streams the stable gateway call. Once the worker resolves its exact
 * server-owned operation, a second authoritative frame with the same call id
 * carries the real executable tool name and arguments. Rebind atomically so
 * execution, persistence, branding, and results all use that operation while
 * retaining only the model-authored activity description for presentation.
 */
function rebindResolvedIntegrationCall(
  toolCall: ToolCallState | undefined,
  toolName: string,
  args: Record<string, unknown> | undefined
): boolean {
  if (!toolCall || toolCall.name !== INTEGRATION_GATEWAY_TOOL) {
    return false
  }
  // Gateway arguments may arrive over several generating/final frames. Keep
  // the newest complete snapshot so the eventual authoritative operation frame
  // can retain the model-authored presentation description.
  if (toolName === INTEGRATION_GATEWAY_TOOL) {
    if (args) toolCall.params = args
    return true
  }
  const description = toolCall.params?.description
  if (typeof description === 'string' && description.trim()) {
    toolCall.integrationDescription = description.trim()
  }
  toolCall.name = toolName
  toolCall.params = args
  toolCall.resolvedOperation = true
  applyToolDisplay(toolCall)
  return true
}

/** Reads the run's device binding once per streaming context. */
async function resolveRunDesktopDevice(context: StreamingContext): Promise<string | null> {
  if (context.desktopDeviceId === undefined)
    context.desktopDeviceId = context.runId ? await getRunDesktopDeviceId(context.runId) : null
  return context.desktopDeviceId
}

/**
 * Whether this turn's desktop claims local reads before reading them: a desktop that declared it
 * does, and a bound device's background executor claims every desktop call.
 */
function desktopClaimsLocalReads(
  options: OrchestratorOptions | undefined,
  desktopDeviceId: string | null
): boolean {
  return options?.desktopClaimsLocalReads === true || desktopDeviceId !== null
}

/**
 * How long a workflow tool waits for a chat view to pick it up before the server runs it. The
 * caller declared its executors at turn setup (ChatRequest.clientCapabilities): no pickup
 * capability means no wait. With the capability, a turn no view is reading waits only for one
 * that is re-attaching, and a view that attached by the end of that short wait (a reload) gets
 * the rest of the full grace. The claim arbitration is the same either way.
 */
async function workflowToolPickupGrace(
  options: OrchestratorOptions
): Promise<{ graceMs: number; extendGrace?: () => Promise<number> }> {
  if (options.clientToolPickupExpected === false) return { graceMs: 0 }
  const hasClientViewer = options.hasClientViewer
  if (!hasClientViewer) return { graceMs: COPILOT_WORKFLOW_TOOL_CLIENT_GRACE_MS }
  const viewing = () => hasClientViewer().catch(() => true)
  if (await viewing()) return { graceMs: COPILOT_WORKFLOW_TOOL_CLIENT_GRACE_MS }
  return {
    graceMs: COPILOT_WORKFLOW_TOOL_NO_VIEWER_GRACE_MS,
    extendGrace: async () =>
      (await viewing())
        ? COPILOT_WORKFLOW_TOOL_CLIENT_GRACE_MS - COPILOT_WORKFLOW_TOOL_NO_VIEWER_GRACE_MS
        : 0,
  }
}

/**
 * Upsert the durable `async_tool_calls` row before the authoritative tool-call
 * SSE frame is forwarded to the client, so `/api/copilot/confirm` and
 * `/api/copilot/tool-permission` can never race ahead of the row that
 * identifies the call. This is the sole persistence point for client-executable
 * tools; gating mirrors the client-wait branch in `dispatchToolExecution`.
 *
 * A tool awaiting user approval is also persisted here whatever its route,
 * because the prompt has to outlive the page: the row is what a reloaded tab's
 * decision posts against.
 *
 * Also stamps `awaiting_approval` onto the outgoing frame so the browser and
 * the persisted content block both record that the call is gated.
 */
export async function prePersistClientExecutableToolCall(
  event: StreamEvent,
  context: StreamingContext,
  options?: OrchestratorOptions,
  execContext?: ExecutionContext
): Promise<void> {
  if (event.type !== 'tool') return
  if (!isToolCallStreamEvent(event)) return

  const data = event.payload
  const isGenerating = data.status === TOOL_CALL_STATUS.generating
  const isPartial = data.partial === true || isGenerating
  // Only a live, complete call can be held behind a prompt; drop the stamp on any other frame.
  if (data.replay || isPartial) {
    if (data.status === TOOL_AWAITING_APPROVAL_STATUS) data.status = undefined
    return
  }

  // The server refuses it as it would run it, so nothing asks the person about it or hands it to them.
  if (
    !(await isToolAllowed(
      data.execName ?? data.toolName,
      execContext ?? { chatId: context.chatId }
    ))
  ) {
    if (data.status === TOOL_AWAITING_APPROVAL_STATUS) data.status = undefined
    return
  }

  const ui = getToolCallUI(data)
  const catalogEntry = getToolEntry(data.toolName)
  const isInternal = ui.internal === true || catalogEntry?.internal === true
  const assistantOperation =
    execContext?.requestMode === 'assistant' &&
    execContext.organizationId &&
    isAssistantActionTool(data.execName ?? data.toolName)
  let assistantAction:
    Awaited<ReturnType<typeof prepareOrganizationAssistantAction.execute>> | undefined
  let assistantBinding: AssistantActionBinding | undefined
  let assistantRefusal: OrchestrationError | null = null
  if (assistantOperation) {
    if (!context.runId || !execContext)
      throw new Error('Assistant actions require an active organization conversation.')
    const customSourceCall = isCustomMcpToolId(data.execName ?? data.toolName)
    /**
     * A custom source's binding depends on the account and tool as they are now, so a call
     * delivered again keeps the one it was recorded with; claiming it compares the two.
     */
    const recorded = customSourceCall ? await getAsyncToolCall(data.toolCallId) : null
    assistantBinding = recorded?.assistantAction ?? undefined
    try {
      if (!customSourceCall)
        assistantBinding = resolveAssistantActionBinding(
          data.execName ?? data.toolName,
          data.arguments ?? {}
        )
      if (isInternal || ui.hidden === true || data.workspaceId)
        throw new OrchestrationError(
          'forbidden',
          'Assistant actions require a visible call in an active organization conversation.'
        )
      assistantAction = await executeCopilotAssistantAction(
        { ...execContext, toolCallId: data.toolCallId },
        prepareOrganizationAssistantAction,
        {
          runId: context.runId,
          toolCallId: data.toolCallId,
          toolId: data.execName ?? data.toolName,
          args: data.arguments ?? {},
        }
      )
      if (customSourceCall && !recorded) assistantBinding = assistantAction.binding
    } catch (error) {
      assistantRefusal = asOrchestrationError(error)
      if (!assistantRefusal || assistantRefusal.code === 'internal') throw error
    }
  }

  // The worker stamps this for resolved integration operations; Sim stamps it below for
  // catalog-declared tools. Normalizing here means the dispatch path only ever
  // has to read the frame.
  //
  // Resolved before the internal short-circuit on purpose: a stamp that
  // survives to the client with nothing gating it behind renders a card whose
  // buttons answer into the void.
  const frameRequestsApproval = data.status === TOOL_AWAITING_APPROVAL_STATUS
  const gated = assistantRefusal
    ? false
    : assistantAction
      ? assistantAction.policy === 'ask'
      : !isInternal &&
        toolCallNeedsApproval(
          data.toolName,
          context,
          options ?? {},
          frameRequestsApproval,
          data.arguments,
          data.execName
        )
  if (gated) {
    data.status = TOOL_AWAITING_APPROVAL_STATUS
  } else if (frameRequestsApproval) {
    // The worker asked for a prompt this surface will not hold — the feature is off,
    // the tool is internal, or the user already allowed it for good. Clear the
    // stamp so the row renders as an ordinary call.
    data.status = undefined
  }

  if (isInternal && !assistantOperation) return

  if (!gated && !assistantOperation) {
    if (!ui.clientExecutable) return

    const delegateWorkflowRunToClient = isWorkflowToolName(data.toolName)
    const userLocalVfsCall = isUserLocalVfsToolCall(data.toolName, data.arguments)
    if (isSimExecuted(data.toolName) && !delegateWorkflowRunToClient && !userLocalVfsCall) return
  }

  if (!context.runId) return

  // Pin the workflow target into the arguments before they are sealed, persisted,
  // and forwarded, so the row, the browser, and the completion waiter all read one
  // explicit field.
  //
  // They used to disagree: the server resolved `args.workflowId ?? run.workflowId`
  // while the browser resolved `args.workflowId ?? activeWorkflowId`. In a
  // workspace chat `copilot_runs.workflow_id` is NULL, so every call that omitted
  // the (optional) argument resolved to nothing server-side and to the open tab
  // client-side — a guaranteed rejection at the execute endpoint.
  if (isWorkflowToolName(data.toolName)) {
    const targetWorkflowId = resolveWorkflowToolTargetId(data.arguments, execContext?.workflowId)
    if (targetWorkflowId) {
      data.arguments = { ...(data.arguments ?? {}), workflowId: targetWorkflowId }
    }
  }

  let sealedContext: Awaited<ReturnType<typeof sealClientToolContext>> | undefined
  if (execContext?.resolvedSecretTraceRegistry) {
    try {
      sealedContext = await sealClientToolContext({
        toolCallId: data.toolCallId,
        runId: context.runId,
        userId: execContext.userId,
        registry: execContext.resolvedSecretTraceRegistry,
        toolInput: data.arguments,
      })
    } catch (error) {
      execContext.resolvedSecretTraceRegistry.markIncomplete('client-tool-seal-failed')
      logger.warn('Failed to seal client tool provenance', {
        toolCallId: data.toolCallId,
        error: getSafeErrorDiagnostics(error),
      })
    }
  }

  const desktopDeviceId = isBackgroundDesktopToolCall(data.toolName, data.arguments)
    ? await resolveRunDesktopDevice(context)
    : null

  await upsertAsyncToolCall({
    runId: context.runId,
    toolCallId: data.toolCallId,
    toolName: data.toolName,
    executableName: data.execName ?? data.toolName,
    targetWorkspaceId: data.workspaceId,
    args: data.arguments,
    ...(assistantBinding
      ? {
          assistantAction: assistantBinding,
          executionRetryable: assistantBinding.effect === 'read',
        }
      : {}),
    sealedContext,
    // Desktop calls the desktop claims on pickup (browser, terminal, import,
    // and local reads when this turn's desktop or its bound background
    // executor claims them) cross a second, native authorization boundary.
    // Leave those rows pending until the desktop atomically claims them, so a
    // replayed event cannot act twice and a call nobody picks up can fail fast.
    // All other client tools retain the established "already dispatched"
    // running state. A gated tool is likewise pending: nothing has been
    // dispatched yet.
    status:
      assistantOperation ||
      gated ||
      isClaimedOnPickup(
        data.toolName,
        data.arguments,
        desktopClaimsLocalReads(options, desktopDeviceId)
      )
        ? ASYNC_TOOL_STATUS.pending
        : ASYNC_TOOL_STATUS.running,
    permissionRequested: gated,
    executionDeadlineAt: toDeadlineDate(frameToolDeadlineAt(data.deadlineMs, Date.now())),
  }).catch((err) => {
    if (assistantOperation || err instanceof AsyncToolCallOwnershipError) throw err
    logger.warn('Failed to pre-persist async tool row before forwarding call frame', {
      toolCallId: data.toolCallId,
      toolName: data.toolName,
      error: getSafeErrorDiagnostics(err),
    })
  })
  if (assistantRefusal && execContext) {
    const settlement = await settleToolCallFailure({
      toolCallId: data.toolCallId,
      runId: context.runId,
      userId: execContext.userId,
      message: assistantRefusal.message,
      data: { error: assistantRefusal.message, notStarted: true },
      unclaimedOnly: true,
    })
    if (settlement === 'failed') throw new Error('Assistant refusal could not be recorded.')
  }
  // The device lists the call for the user's decision; it claims it only once allowed.
  if (gated && desktopDeviceId) ringDesktopInbox(desktopDeviceId, 'approval')
}

/**
 * Unified tool event handler for both main and subagent scopes.
 *
 * The main vs subagent differences are:
 * - Subagent requires a parentToolCallId and tracks tool calls in subAgentToolCalls
 * - Subagent result phase also updates the subAgentToolCalls record
 * - Subagent call phase stores in both subAgentToolCalls and context.toolCalls
 * - Main call phase only stores in context.toolCalls
 */
export async function handleToolEvent(
  event: StreamEvent,
  context: StreamingContext,
  execContext: ExecutionContext,
  options: OrchestratorOptions,
  scope: ToolScope
): Promise<void> {
  const isSubagent = scope === 'subagent'
  const parentToolCallId = isSubagent ? getScopedParentToolCallId(event) : undefined
  const agentId = event.scope?.agentId ?? 'main'

  if (isSubagent && !parentToolCallId) return

  if (event.type !== 'tool') {
    return
  }

  if (isToolArgsDeltaStreamEvent(event)) {
    handleToolArgsDelta(event.payload, context)
    return
  }

  // A tool event breaks the thinking stream. Flush any open thinking
  // block into contentBlocks BEFORE we add the tool_call block, or
  // contentBlocks will end up with tool_call before thinking — which
  // re-renders on reload in the wrong order (Mothership group above
  // the Thinking block, even though thinking happened first). A subagent
  // tool event flushes only its OWN lane so a concurrent sibling's thinking
  // is left intact; a main tool event flushes all subagent lanes.
  if (isSubagent && parentToolCallId) {
    flushSubagentThinkingBlock(context, parentToolCallId)
  } else {
    flushSubagentThinkingBlock(context)
  }
  flushThinkingBlock(context)

  if (isToolResultStreamEvent(event)) {
    handleResultPhase(event.payload, context, parentToolCallId)
    return
  }

  if (!isToolCallStreamEvent(event)) {
    return
  }

  if (!parentToolCallId && !context.answerBreaks.has(event.payload.toolCallId))
    context.answerBreaks.set(event.payload.toolCallId, context.accumulatedContent.length)
  if (!parentToolCallId && !event.payload.replay) {
    context.sawMainToolCall = true
    context.finalAssistantContent = ''
  }

  await handleCallPhase(
    event.payload,
    context,
    execContext,
    options,
    parentToolCallId,
    scope,
    agentId,
    getScopedSpanIdentity(event)
  )
}

function handleResultPhase(
  data: MothershipStreamV1ToolResultPayload,
  context: StreamingContext,
  parentToolCallId: string | undefined
): void {
  const { toolCallId, toolName } = data
  const mainToolCall = ensureTerminalToolCallState(context, toolCallId, toolName)
  const { success, hasResultData } = inferToolSuccess(data)
  let status: MothershipStreamV1ToolOutcome
  if (data.status === MothershipStreamV1ToolOutcome.cancelled) {
    status = MothershipStreamV1ToolOutcome.cancelled
  } else if (data.status === MothershipStreamV1ToolOutcome.skipped) {
    status = MothershipStreamV1ToolOutcome.skipped
  } else if (data.status === MothershipStreamV1ToolOutcome.rejected) {
    status = MothershipStreamV1ToolOutcome.rejected
  } else {
    status = success ? MothershipStreamV1ToolOutcome.success : MothershipStreamV1ToolOutcome.error
  }
  const endTime = Date.now()
  const errorMessage =
    !success && status !== MothershipStreamV1ToolOutcome.skipped
      ? getToolResultErrorMessage(data) ||
        (status === MothershipStreamV1ToolOutcome.cancelled
          ? 'Tool cancelled'
          : status === MothershipStreamV1ToolOutcome.rejected
            ? 'Tool rejected'
            : 'Tool failed')
      : undefined

  if (parentToolCallId) {
    const toolCalls = context.subAgentToolCalls[parentToolCallId] || []
    const subAgentToolCall = toolCalls.find((tc) => tc.id === toolCallId)
    if (subAgentToolCall) {
      setTerminalToolCallState(subAgentToolCall, {
        status,
        ...(hasResultData ? { output: data.output } : {}),
        ...(errorMessage ? { error: errorMessage } : {}),
        endTime,
      })
    }
  }

  setTerminalToolCallState(mainToolCall, {
    status,
    ...(hasResultData ? { output: data.output } : {}),
    ...(errorMessage ? { error: errorMessage } : {}),
    endTime,
  })
  stampToolCallBlockEnd(context, toolCallId, endTime)
  markToolResultSeen(context, toolCallId)
}

function stampToolCallBlockEnd(
  context: StreamingContext,
  toolCallId: string,
  endTime: number
): void {
  for (let i = context.contentBlocks.length - 1; i >= 0; i--) {
    const block = context.contentBlocks[i]
    if (block.type === 'tool_call' && block.toolCall?.id === toolCallId) {
      if (block.endedAt === undefined) block.endedAt = endTime
      return
    }
  }
}

const ALREADY_WAITING_FOR_USER_MESSAGE =
  'Already waiting for the user. Wait for that answer instead of asking again.'

/**
 * Whether an earlier call of this run still waits on the user: one Done button at a time. Only an
 * earlier one counts, so two waits dispatched together never refuse each other.
 */
function isWaitingForUserElsewhere(context: StreamingContext, toolCallId: string): boolean {
  for (const call of context.toolCalls.values()) {
    if (call.id === toolCallId) return false
    if (call.name === WAIT_FOR_USER_TOOL && call.status === 'executing') return true
  }
  return false
}

/**
 * The completion a client wait reports for a call Sim settled itself: whatever the settlement
 * left on the call, which is the desktop's own result when that landed first.
 */
function settledClientCompletion(toolCall: ToolCallState): AsyncTerminalCompletionSnapshot {
  const status =
    toolCall.status === MothershipStreamV1ToolOutcome.success ||
    toolCall.status === MothershipStreamV1ToolOutcome.cancelled
      ? toolCall.status
      : MothershipStreamV1ToolOutcome.error
  return {
    status,
    ...(toolCall.error ? { message: toolCall.error } : {}),
    ...(toolCall.result?.output !== undefined ? { data: toolCall.result.output } : {}),
  }
}

/**
 * Adopts the deadline recorded when the call was first handed (a takeover re-hands its parked
 * calls), so an approval or client wait gets only what remains of it. Server executions adopt it
 * from their own upsert. A recorded deadline that cannot be read before the frame's runs out
 * counts as spent: the frame's could be later than the one the worker is holding the call to.
 */
async function adoptRecordedToolDeadline(toolCall: ToolCallState): Promise<void> {
  if (toolCall.deadlineAt === undefined) return
  try {
    const recorded = (
      await withinDeadline(() => getAsyncToolCall(toolCall.id), toolCall.deadlineAt)
    )?.executionDeadlineAt
    if (recorded) toolCall.deadlineAt = recorded.getTime()
  } catch (error) {
    logger.warn('Could not read a tool call deadline; treating it as spent', {
      toolCallId: toolCall.id,
      error: getSafeErrorDiagnostics(error),
    })
    toolCall.deadlineAt = Date.now()
  }
}

async function handleCallPhase(
  data: ToolCallStreamEvent['payload'],
  context: StreamingContext,
  execContext: ExecutionContext,
  options: OrchestratorOptions,
  parentToolCallId: string | undefined,
  scope: ToolScope,
  agentId: string,
  spanIdentity: { spanId?: string; parentSpanId?: string }
): Promise<void> {
  const { toolCallId, toolName } = data
  const args = data.arguments
  const isGenerating = data.status === TOOL_CALL_STATUS.generating
  const isPartial = data.partial === true || isGenerating
  const existing = context.toolCalls.get(toolCallId)
  const activityDescription = normalizeToolActivityDescription(data.activityDescription)
  if (existing) {
    existing.agentId ??= agentId
    existing.activityDescription ??= activityDescription
  }
  /** Persist visible labels even when the introducing discovery call is omitted from the transcript. */
  const suppliedActivity =
    readFrameActivity({ toolName, args }, existing) ?? readCallActivity(existing)
  const activity = suppliedActivity?.completedTitle
    ? suppliedActivity
    : suppliedActivity &&
      Array.from(context.toolCalls.values())
        .filter((tool) => tool.agentId === agentId && tool.parentToolCallId === parentToolCallId)
        .map(readCallActivity)
        .find((candidate) => candidate?.id === suppliedActivity.id && candidate.completedTitle)
  // Kept off `args`, which execute as given (an MCP schema refuses keys it never declared).
  if (existing && activity) existing.activity = activity
  const isSubagent = scope === 'subagent'
  const ui = getToolCallUI(data)

  if (isPartial && shouldDelayVfsPlaceholder(toolName, args)) return

  if (
    existing &&
    (context.pendingToolPromises.has(toolCallId) ||
      existing.status === 'awaiting_approval' ||
      existing.status === 'executing')
  ) {
    applyToolDisplay(existing)
    return
  }

  if (existing && data.workspaceId) existing.targetWorkspaceId = data.workspaceId

  if (isSubagent) {
    if (wasToolResultSeen(context, toolCallId) || existing?.endTime) {
      if (!rebindResolvedIntegrationCall(existing, toolName, args)) {
        if (existing) updateToolCallFromFrame(existing, toolName, args, !isPartial)
      }
      applyToolDisplay(existing)
      return
    }
  } else {
    if (
      existing?.endTime ||
      (existing && existing.status !== 'pending' && existing.status !== 'executing')
    ) {
      if (!rebindResolvedIntegrationCall(existing, toolName, args)) {
        updateToolCallFromFrame(existing, toolName, args, !isPartial)
      }
      applyToolDisplay(existing)
      return
    }
  }

  if (isSubagent) {
    registerSubagentToolCall(
      context,
      toolCallId,
      toolName,
      args,
      parentToolCallId!,
      agentId,
      ui,
      spanIdentity,
      !isPartial,
      activityDescription
    )
  } else {
    registerMainToolCall(
      context,
      toolCallId,
      toolName,
      args,
      existing,
      agentId,
      ui,
      !isPartial,
      activityDescription
    )
  }

  const registered = context.toolCalls.get(toolCallId)
  if (registered && data.workspaceId) registered.targetWorkspaceId = data.workspaceId
  if (registered && activity) registered.activity = activity
  if (isPartial || data.replay) return
  if (!isSubagent && wasToolResultSeen(context, toolCallId)) return
  if (context.pendingToolPromises.has(toolCallId) || existing?.status === 'executing') {
    return
  }

  const toolCall = context.toolCalls.get(toolCallId)
  if (!toolCall) return

  // Capture the invoking subagent's channel id so the executor can thread it
  // into the server tool context — this is what scopes the prepare_file_edit ->
  // apply_file_edit intent handoff to one file subagent under concurrency.
  if (parentToolCallId) toolCall.parentToolCallId = parentToolCallId
  if (data.execName) toolCall.execName = data.execName
  toolCall.deadlineAt ??= frameToolDeadlineAt(data.deadlineMs, Date.now())
  if (isWorkflowToolName(toolName))
    toolCall.waitTimeoutMs ??= frameWorkflowWaitMs(data.waitTimeoutMs)

  const readPath = typeof args?.path === 'string' ? args.path : undefined
  if (toolName === 'read' && readPath?.startsWith('internal/')) return

  const { clientExecutable, simExecutable, internal } = ui
  const catalogEntry = getToolEntry(toolName)
  const isInternal = internal || catalogEntry?.internal === true
  // The frame's executor is authoritative over the static catalog: a backend-executed
  // ('go') frame must never be dispatched here even when the catalog lists the name as
  // sim-routed — the worker runs some legacy-named tools in-process, and a stale-catalog
  // dispatch raced them with a second, handlerless execution ("No handler for tool").
  const staticSimExecuted = isSimExecuted(toolName) && data.executor !== 'go'
  const willDispatch = !isInternal && (staticSimExecuted || simExecutable || clientExecutable)
  logger.info('Tool call routing decision', {
    toolCallId,
    toolName,
    scope,
    isSubagent,
    parentToolCallId,
    executor: data.executor,
    clientExecutable,
    simExecutable,
    staticSimExecuted,
    internal: isInternal,
    hasPendingPromise: context.pendingToolPromises.has(toolCallId),
    existingStatus: existing?.status,
    willDispatch,
  })
  if (isInternal) return
  if (!willDispatch) return

  await dispatchToolExecution(
    toolCall,
    toolCallId,
    toolName,
    args,
    context,
    execContext,
    options,
    clientExecutable,
    scope,
    isToolHiddenInUi(toolName) || ui.hidden === true,
    data.status === TOOL_AWAITING_APPROVAL_STATUS
  )
}

function shouldDelayVfsPlaceholder(
  toolName: string,
  args: Record<string, unknown> | undefined
): boolean {
  return (toolName === 'read' || toolName === 'glob') && !args
}

function removeToolCallContentBlock(context: StreamingContext, toolCallId: string): void {
  for (let i = context.contentBlocks.length - 1; i >= 0; i--) {
    const block = context.contentBlocks[i]
    if (block.type === 'tool_call' && block.toolCall?.id === toolCallId) {
      context.contentBlocks.splice(i, 1)
    }
  }
}

function updateToolCallFromFrame(
  toolCall: ToolCallState,
  toolName: string,
  args: Record<string, unknown> | undefined,
  finalized: boolean
): void {
  // The partial (draw-only) frame carries the raw SDK tool name (`sim_cli`) because the
  // args that determine the derived per-command name are still streaming; the FINAL frame
  // is authoritative and must refine it, or the display map keys on the raw name forever
  // ("Ran CLI command" instead of "Listed workflows").
  if (toolName && (!toolCall.name || (finalized && toolCall.name !== toolName))) {
    toolCall.name = toolName
  }
  if (finalized || args !== undefined) toolCall.params = args
}

function registerSubagentToolCall(
  context: StreamingContext,
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown> | undefined,
  parentToolCallId: string,
  agentId: string,
  ui: { title?: string; phaseLabel?: string; hidden?: boolean },
  spanIdentity: { spanId?: string; parentSpanId?: string },
  finalized: boolean,
  activityDescription?: string
): void {
  if (!context.subAgentToolCalls[parentToolCallId]) {
    context.subAgentToolCalls[parentToolCallId] = []
  }
  const hideFromUi = isToolHiddenInUi(toolName) || ui.hidden === true
  let toolCall = context.toolCalls.get(toolCallId)
  if (toolCall) {
    if (!rebindResolvedIntegrationCall(toolCall, toolName, args)) {
      updateToolCallFromFrame(toolCall, toolName, args, finalized)
    }
    applyToolDisplay(toolCall)
    if (hideFromUi) removeToolCallContentBlock(context, toolCallId)
  } else {
    toolCall = {
      id: toolCallId,
      name: toolName,
      status: 'pending',
      agentId,
      ...(activityDescription ? { activityDescription } : {}),
      params: args,
      startTime: Date.now(),
    }
    applyToolDisplay(toolCall)
    context.toolCalls.set(toolCallId, toolCall)
    const parentToolCall = context.toolCalls.get(parentToolCallId)
    if (!hideFromUi) {
      addContentBlock(context, {
        type: 'tool_call',
        toolCall,
        calledBy: parentToolCall?.name,
        parentToolCallId,
        ...spanIdentity,
      })
    }
  }

  const subagentToolCalls = context.subAgentToolCalls[parentToolCallId]
  const existingSubagentToolCall = subagentToolCalls.find((tc) => tc.id === toolCallId)
  if (existingSubagentToolCall) {
    existingSubagentToolCall.agentId ??= agentId
    existingSubagentToolCall.activityDescription ??= activityDescription
    if (!rebindResolvedIntegrationCall(existingSubagentToolCall, toolName, args)) {
      updateToolCallFromFrame(existingSubagentToolCall, toolName, args, finalized)
    }
    applyToolDisplay(existingSubagentToolCall)
  } else {
    subagentToolCalls.push(toolCall)
  }
}

function registerMainToolCall(
  context: StreamingContext,
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown> | undefined,
  existing: ToolCallState | undefined,
  agentId: string,
  ui: { title?: string; phaseLabel?: string; hidden?: boolean },
  finalized: boolean,
  activityDescription?: string
): void {
  const hideFromUi = isToolHiddenInUi(toolName) || ui.hidden === true
  if (existing) {
    if (!rebindResolvedIntegrationCall(existing, toolName, args)) {
      updateToolCallFromFrame(existing, toolName, args, finalized)
    }
    applyToolDisplay(existing)
    if (hideFromUi) {
      removeToolCallContentBlock(context, toolCallId)
      return
    }
    if (
      !hideFromUi &&
      !context.contentBlocks.some((b) => b.type === 'tool_call' && b.toolCall?.id === toolCallId)
    ) {
      addContentBlock(context, { type: 'tool_call', toolCall: existing })
    }
  } else {
    const created: ToolCallState = {
      id: toolCallId,
      name: toolName,
      status: 'pending',
      agentId,
      ...(activityDescription ? { activityDescription } : {}),
      params: args,
      startTime: Date.now(),
    }
    applyToolDisplay(created)
    context.toolCalls.set(toolCallId, created)
    if (!hideFromUi) {
      addContentBlock(context, { type: 'tool_call', toolCall: created })
    }
  }
}

async function dispatchToolExecution(
  toolCall: ToolCallState,
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown> | undefined,
  context: StreamingContext,
  execContext: ExecutionContext,
  options: OrchestratorOptions,
  clientExecutable: boolean,
  scope: ToolScope,
  hiddenInUi = false,
  frameRequestsApproval = false
): Promise<void> {
  const scopeLabel = scope === 'subagent' ? 'subagent ' : ''

  const fireToolExecution = (
    execContextOverride?: ExecutionContext
  ): Promise<AsyncCompletionSignal> => {
    return executeToolAndReport(
      toolCallId,
      context,
      execContextOverride ?? execContext,
      options
    ).catch((err) => {
      logger.error(`Parallel ${scopeLabel}tool execution failed`, {
        toolCallId,
        toolName,
        error: getSafeErrorDiagnostics(err),
      })
      return errorCompletion('Tool execution failed')
    })
  }

  /**
   * Refuse a workflow tool call whose target this side cannot name.
   *
   * The execute endpoint validates the run against the tool call's bound
   * workflow, so dispatching an unbound call only buys a rejection the model
   * cannot interpret. Failing here instead tells it exactly what to send back,
   * and never guesses a workflow on the user's behalf.
   */
  const refuseUnboundWorkflowTool = async (): Promise<AsyncCompletionSignal> => {
    const error = `${toolName} requires an explicit workflowId. This chat is not scoped to a workflow, so there is no current workflow to fall back to — pass the id of the workflow to run.`
    logger.warn('Refusing workflow tool call with no resolvable workflow target', {
      toolCallId,
      toolName,
    })
    setTerminalToolCallState(toolCall, {
      status: MothershipStreamV1ToolOutcome.error,
      output: { error },
      error,
    })
    markToolResultSeen(context, toolCallId)
    await emitSyntheticToolResult(toolCallId, toolCall.name, errorCompletion(error), options)
    return errorCompletion(error)
  }

  // Returns the promise instead of registering it, so the permission gate can
  // wrap the whole thing in one pending promise that stays unsettled until the
  // tool has actually run. Null means nothing was dispatched.
  const startExecution = (): Promise<AsyncCompletionSignal> | null => {
    if (options.interactive === false) {
      if (options.autoExecuteTools === false) return null
      if (abortPendingToolIfStreamDead(toolCall, toolCallId, options, context)) return null
      return fireToolExecution()
    }

    if (clientExecutable) {
      const delegateWorkflowRunToClient = isWorkflowToolName(toolName)
      const userLocalVfsCall = isUserLocalVfsToolCall(toolName, args)
      if (isSimExecuted(toolName) && !delegateWorkflowRunToClient && !userLocalVfsCall) {
        if (abortPendingToolIfStreamDead(toolCall, toolCallId, options, context)) return null
        return fireToolExecution()
      }
      if (
        delegateWorkflowRunToClient &&
        !resolveWorkflowToolTargetId(args, execContext.workflowId)
      ) {
        return refuseUnboundWorkflowTool()
      }
      return waitForClientExecution()
    }

    if (options.autoExecuteTools === false) return null
    if (abortPendingToolIfStreamDead(toolCall, toolCallId, options, context)) return null
    return fireToolExecution()
  }

  if (!(await isToolAllowed(toolCall.execName ?? toolName, execContext))) {
    registerPendingToolPromise(context, toolCallId, fireToolExecution())
    return
  }

  const assistantAction =
    execContext.requestMode === 'assistant' &&
    execContext.organizationId &&
    isAssistantActionTool(toolCall.execName ?? toolName)
  const gated = assistantAction
    ? frameRequestsApproval
    : toolCallNeedsApproval(
        toolName,
        context,
        options,
        frameRequestsApproval,
        args,
        toolCall.execName
      )
  if (gated || clientExecutable) await adoptRecordedToolDeadline(toolCall)
  if (gated) {
    registerPendingToolPromise(
      context,
      toolCallId,
      runGatedToolExecution(
        toolCall,
        toolCallId,
        toolName,
        args,
        clientExecutable
          ? MothershipStreamV1ToolExecutor.client
          : MothershipStreamV1ToolExecutor.sim,
        context,
        options,
        startExecution,
        !hiddenInUi && (!assistantAction || options.interactive !== false)
      )
    )
    return
  }

  const pending = startExecution()
  if (pending) registerPendingToolPromise(context, toolCallId, pending)

  /**
   * A client-executed tool runs in the browser or desktop app; this side only
   * waits for it to report back through `/api/copilot/confirm`.
   */
  function waitForClientExecution(): Promise<AsyncCompletionSignal> {
    toolCall.status = 'executing'
    const waitStartedAt = Date.now()
    const ownTimeoutMs = options.timeout || CLIENT_TOOL_RESULT_TIMEOUT_MS
    // Even past its deadline a wait lasts long enough to read a result the client already saved.
    const timeoutMs = Math.max(
      capToToolDeadline(ownTimeoutMs, toolCall.deadlineAt, Date.now()),
      Math.min(ownTimeoutMs, STORED_RESULT_READ_MS)
    )
    return withCopilotSpan(
      TraceSpan.CopilotToolWaitForClientResult,
      {
        [TraceAttr.ToolName]: toolName,
        [TraceAttr.ToolCallId]: toolCallId,
        [TraceAttr.ToolTimeoutMs]: timeoutMs,
        ...(context.runId ? { [TraceAttr.RunId]: context.runId } : {}),
      },
      async (span) => {
        let completion: AsyncTerminalCompletionSnapshot | null
        const desktopDeviceId = isBackgroundDesktopToolCall(toolName, args)
          ? await resolveRunDesktopDevice(context)
          : null
        // An approval wait or a spent recorded deadline left no time. Only a call nothing claimed
        // provably never ran; a claimed one (a takeover re-hands calls) is read, then settled
        // below as outcome unknown.
        if (
          toolStartWindowClosed(toolCall.deadlineAt, Date.now()) &&
          (await failUnstartedToolCall(
            toolCallId,
            context,
            execContext,
            TOOL_DEADLINE_BEFORE_START_MESSAGE
          ))
        ) {
          completion = settledClientCompletion(toolCall)
        } else if (isWorkflowToolName(toolName)) {
          const race = await raceWorkflowToolClientPickup({
            toolCallId,
            select:
              args &&
              Array.isArray(args.select) &&
              args.select.every((value) => typeof value === 'string')
                ? args.select
                : undefined,
            workflowId: resolveWorkflowToolTargetId(args, execContext.workflowId),
            timeoutMs,
            deadlineAt: toolCall.deadlineAt,
            ...(await workflowToolPickupGrace(options)),
            ...(toolCall.waitTimeoutMs !== undefined
              ? { waitTimeoutMs: toolCall.waitTimeoutMs }
              : {}),
            abortSignal: options.abortSignal,
            registry: execContext.resolvedSecretTraceRegistry,
            runOnServer: (boundExecutionId) => {
              // `executeToolAndReportInner` short-circuits a call that is
              // already 'executing' — which is exactly what this wait set it to
              // before parking. Hand it back the state it dispatches from.
              toolCall.status = 'pending'
              return fireToolExecution({
                ...execContext,
                boundWorkflowExecutionId: boundExecutionId,
              })
            },
          })

          if (race.winner === 'sim') {
            // `executeToolAndReport` already emitted its own `executor: sim`
            // result and marked it seen, so the client-completion bookkeeping
            // below must not run again on top of it.
            span.setAttribute(TraceAttr.ToolExecutor, MothershipStreamV1ToolExecutor.sim)
            if (race.signal) {
              span.setAttribute(TraceAttr.ToolOutcome, race.signal.status)
            }
            return race.signal ?? errorCompletion('Tool completion missing')
          }
          completion = race.completion ?? null
        } else if (
          isClaimedOnPickup(toolName, args, desktopClaimsLocalReads(options, desktopDeviceId))
        ) {
          completion = await waitForDesktopToolCall({
            toolCallId,
            runId: context.runId,
            userId: execContext.userId,
            timeoutMs,
            pickupGraceMs: DESKTOP_TOOL_PICKUP_GRACE_MS,
            desktopDeviceId,
            abortSignal: options.abortSignal,
            registry: execContext.resolvedSecretTraceRegistry,
          })
        } else if (
          toolName === WAIT_FOR_USER_TOOL &&
          isWaitingForUserElsewhere(context, toolCallId)
        ) {
          // The worker refuses a second wait in the same step after its frame already reached Sim.
          await refuseToolCall(toolCallId, context, execContext, ALREADY_WAITING_FOR_USER_MESSAGE)
          completion = settledClientCompletion(toolCall)
        } else if (toolName === WAIT_FOR_USER_TOOL) {
          // Only a run can be resumed by the user's answer.
          completion = !context.runId
            ? errorCompletion('Waiting for the user needs a chat run.')
            : await waitForUserAnswer({
                ...(execContext.chatId
                  ? {
                      chat: {
                        chatId: execContext.chatId,
                        userId: execContext.userId,
                        workspaceId: execContext.workspaceId,
                        organizationId: execContext.organizationId,
                      },
                    }
                  : {}),
                toolCallId,
                runId: context.runId,
                userId: execContext.userId,
                timeoutMs,
                abortSignal: options.abortSignal,
                registry: execContext.resolvedSecretTraceRegistry,
              })
        } else {
          completion = await waitForClientToolCompletion({
            toolCallId,
            runId: context.runId,
            userId: execContext.userId,
            timeoutMs,
            abortSignal: options.abortSignal,
            registry: execContext.resolvedSecretTraceRegistry,
          })
        }
        span.setAttribute(TraceAttr.ToolExecutor, MothershipStreamV1ToolExecutor.client)
        if (completion === null && toolDeadlinePassed(toolCall.deadlineAt, Date.now())) {
          // A call nothing claimed never ran. A claimed one is settled durably as outcome
          // unknown, so a desktop that claimed it stops renewing it.
          if (
            !(await failUnstartedToolCall(
              toolCallId,
              context,
              execContext,
              TOOL_DEADLINE_BEFORE_START_MESSAGE
            ))
          )
            await failPendingToolCall(
              toolCallId,
              context,
              execContext,
              TOOL_DEADLINE_EXCEEDED_MESSAGE
            )
          completion = settledClientCompletion(toolCall)
        }
        // Both waiters resolve `T | null`, never undefined — comparing against
        // undefined made this a constant `true` and hid every timeout.
        span.setAttribute(TraceAttr.ToolCompletionReceived, completion !== null)
        if (completion) {
          span.setAttribute(TraceAttr.ToolOutcome, completion.status)
        }
        logger.info('Client tool execution settled', {
          toolCallId,
          toolName,
          outcome: completion?.status ?? 'missing',
          durationMs: Date.now() - waitStartedAt,
        })
        const backgroundIsSuccess = toolName === 'run_workflow' && args?.async === true
        handleClientCompletion(context, toolCall, toolCallId, completion, backgroundIsSuccess)
        await emitSyntheticToolResult(
          toolCallId,
          toolCall.name,
          completion,
          options,
          backgroundIsSuccess
        )
        return completion ?? errorCompletion('Tool completion missing')
      }
    ).catch((err) => {
      logger.error(`Client-executable ${scopeLabel}tool wait failed`, {
        toolCallId,
        toolName,
        durationMs: Date.now() - waitStartedAt,
        error: getSafeErrorDiagnostics(err),
      })
      return errorCompletion('Tool wait failed')
    })
  }
}
