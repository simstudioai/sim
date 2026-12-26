import { browserToolRendererTimeoutMs, isCurrentBrowserToolName } from '@sim/browser-protocol'
import type { AssistantActionBinding } from '@sim/db/schema'
import { COMPUTER_USE_TOOL_TIMEOUT_MS } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { isTerminalToolName, resolveRunWaitMs } from '@sim/terminal-protocol'
import { toError } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import {
  claimOrganizationAssistantAction,
  prepareOrganizationAssistantAction,
} from '@/lib/assistant-actions/application/admission'
import { resolveAssistantActionBinding } from '@/lib/assistant-actions/binding'
import { withAssistantActionExecution } from '@/lib/assistant-actions/execution-scope'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import { asOrchestrationError, OrchestrationError } from '@/lib/core/orchestration/types'
import { isCustomMcpToolId } from '@/lib/credential-groups/managed-mcp-connectors'
import { executeCopilotAssistantAction } from '@/lib/mothership/application/assistant-actions'
import { isAssistantActionTool } from '@/lib/mothership/assistant/tool-policy'
import { AsyncToolCallOwnershipError } from '@/lib/mothership/async-runs/errors'
import {
  ASYNC_TOOL_STATUS,
  type AsyncCompletionEnvelope,
  type AsyncCompletionSignal,
} from '@/lib/mothership/async-runs/lifecycle'
import {
  type CompleteAsyncToolCallInput,
  completePendingAsyncToolCall,
  getAsyncToolCall,
  markAsyncToolRunning,
  type SimToolExecutionClaim,
  upsertAsyncToolCall,
} from '@/lib/mothership/async-runs/repository'
import { hasCopilotResourceAdmission } from '@/lib/mothership/auth/application-delegation'
import { runSecretAuthority } from '@/lib/mothership/auth/run-authority'
import { withToolServiceMeter } from '@/lib/mothership/billing/service-meter'
import { isToolAllowed, TOOL_NOT_ALLOWED_MESSAGE } from '@/lib/mothership/chat/policy'
import {
  CLIENT_TOOL_RESULT_TIMEOUT_MS,
  PERMISSION_WAIT_TIMEOUT_MS,
  TOOL_WATCHDOG_DEFAULT_MS,
  TOOL_WATCHDOG_LONG_RUNNING_MS,
} from '@/lib/mothership/constants'
import {
  MothershipStreamV1EventType,
  MothershipStreamV1ToolExecutor,
  MothershipStreamV1ToolMode,
  MothershipStreamV1ToolOutcome,
  MothershipStreamV1ToolPhase,
} from '@/lib/mothership/generated/mothership-stream-v1'
import { WAIT_FOR_USER_SECONDS, WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import {
  ApplyFileEdit,
  Ffmpeg,
  GenerateApiKey,
  GenerateAudio,
  GenerateImage,
  GenerateVideo,
  PrepareFileEdit,
  Run,
  RunBlock,
  RunCode,
  RunFromBlock,
  RunFunction,
  RunWorkflow,
  RunWorkflowUntilBlock,
} from '@/lib/mothership/generated/tool-catalog-v1'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import {
  publishToolConfirmation,
  waitForToolConfirmation,
} from '@/lib/mothership/persistence/tool-confirm'
import { recordSimToolMetric } from '@/lib/mothership/request/metrics'
import { withCopilotSpan, withCopilotToolSpan } from '@/lib/mothership/request/otel'
import { markToolResultSeen } from '@/lib/mothership/request/sse-utils'
import {
  getToolCallTerminalData,
  requireToolCallError,
  setTerminalToolCallState,
} from '@/lib/mothership/request/tool-call-state'
import { settleToolCallFailure } from '@/lib/mothership/request/tools/call-failure'
import { waitForClientToolCompletion } from '@/lib/mothership/request/tools/client'
import {
  SEALED_CLIENT_TOOL_COMPLETION_FIELD,
  SEALED_CLIENT_TOOL_PROJECTION_FIELD,
} from '@/lib/mothership/request/tools/client-completion-seal.server'
import {
  capToToolDeadline,
  toDeadlineDate,
  TOOL_DEADLINE_BEFORE_START_MESSAGE,
  toolStartWindowClosed,
} from '@/lib/mothership/request/tools/deadline'
import { desktopToolNotStarted } from '@/lib/mothership/request/tools/desktop-wait'
import {
  type ToolExecutionLifetime,
  withToolExecutionLifetime,
} from '@/lib/mothership/request/tools/execution-lifetime'
import { maybeWriteOutputToFile } from '@/lib/mothership/request/tools/files'
import {
  runGatedToolExecution,
  TOOL_AWAITING_APPROVAL_STATUS,
} from '@/lib/mothership/request/tools/permission'
import {
  describeWithholdingCause,
  inspectToolResultForCopilot,
  measureToolParams,
  measureToolResultContent,
} from '@/lib/mothership/request/tools/resolved-secret-result'
import { handleResourceSideEffects } from '@/lib/mothership/request/tools/resources'
import { toolStatusOutput } from '@/lib/mothership/request/tools/status-output'
import {
  maybeWriteOutputToTable,
  maybeWriteReadCsvToTable,
} from '@/lib/mothership/request/tools/tables'
import {
  type ExecutionContext,
  isTerminalToolCallStatus,
  type OrchestratorOptions,
  type StreamEvent,
  type StreamingContext,
  type ToolCallState,
} from '@/lib/mothership/request/types'
import {
  ensureHandlersRegistered,
  executeTool,
  recordRefusedChatTool,
} from '@/lib/mothership/tool-executor'
import {
  isBackgroundDesktopToolCall,
  isDesktopToolCall,
  isLocalReadToolCall,
} from '@/lib/mothership/tools/desktop-tools'
import { withSandboxResourceScope } from '@/lib/mothership/tools/sandbox-resources'
import { isMcpTool } from '@/executor/constants'

const logger = createLogger('CopilotSseToolExecution')

function hasOutputValue(result: { output?: unknown } | undefined): result is { output: unknown } {
  return result !== undefined && Object.hasOwn(result, 'output')
}

function buildCompletionSignal(input: {
  status: AsyncCompletionSignal['status']
  message?: string
  data?: unknown
}): AsyncCompletionSignal {
  return {
    status: input.status,
    ...(input.message !== undefined ? { message: input.message } : {}),
    ...(input.data !== undefined ? { data: input.data } : {}),
  }
}

function publishTerminalToolConfirmation(input: {
  toolCallId: string
  status: AsyncCompletionEnvelope['status']
  message?: string
  data?: unknown
}): void {
  publishToolConfirmation({
    toolCallId: input.toolCallId,
    status: input.status,
    message: input.message,
    data: input.data,
    timestamp: new Date().toISOString(),
  })
}

function abortRequested(
  context: StreamingContext,
  execContext: ExecutionContext,
  options?: OrchestratorOptions
): boolean {
  return Boolean(
    options?.abortSignal?.aborted || execContext.abortSignal?.aborted || context.wasAborted
  )
}

/**
 * Tool classes whose legitimate runtime can far exceed the default watchdog:
 * workflow executions, sandboxed code, media/image/audio generation, deep
 * research, large downloads, knowledge-base indexing, and file-content
 * producers (create/edit/materialize hit the E2B doc compile/recalc/render
 * pipeline on doc-backed files). They get the long watchdog cap; everything
 * else (read/glob/grep/metadata CRUD/...) must settle within the strict
 * default or be failed so the run can continue.
 */
const LONG_RUNNING_TOOL_IDS: ReadonlySet<string> = new Set([
  // Embedded CLI commands retain their own request budgets, including synchronous runs.
  'sim_cli',
  Run.id,
  RunBlock.id,
  RunFromBlock.id,
  RunWorkflow.id,
  RunWorkflowUntilBlock.id,
  RunFunction.id,
  RunCode.id,
  GenerateImage.id,
  GenerateAudio.id,
  GenerateVideo.id,
  Ffmpeg.id,
  ApplyFileEdit.id,
  PrepareFileEdit.id,
  // Waits for Power BI's asynchronous export job under its own timeout (up to an hour).
  'powerbi_export_report',
])

export function toolWatchdogTimeoutMs(toolName: string | undefined): number {
  return toolName &&
    (LONG_RUNNING_TOOL_IDS.has(toolName) || isMcpTool(toolName) || isCustomMcpToolId(toolName))
    ? TOOL_WATCHDOG_LONG_RUNNING_MS
    : TOOL_WATCHDOG_DEFAULT_MS
}

type PendingToolCall = Pick<ToolCallState, 'name' | 'status'> &
  Partial<Pick<ToolCallState, 'params' | 'execName' | 'deadlineAt'>>

/**
 * How long the resume gate may wait on one pending tool call, from now: its own budget below,
 * ended by the call's deadline when the worker named one.
 */
export function pendingToolWaitBudgetMs(
  toolCall: PendingToolCall | undefined,
  desktopDeviceId?: string | null
): number {
  return capToToolDeadline(
    ownPendingToolWaitBudgetMs(toolCall, desktopDeviceId),
    toolCall?.deadlineAt,
    Date.now()
  )
}

/**
 * Permission prompts wait as long as the permission wait itself. Browser calls share the
 * renderer's budget so authorization and native queueing cannot outlive the resume gate. A
 * desktop call on a device-bound run gets the full client budget: its wait fails it once the
 * device is offline, its pickup window closes or its lease lapses, and otherwise it runs as long
 * as the device renews it.
 */
function ownPendingToolWaitBudgetMs(
  toolCall: PendingToolCall | undefined,
  desktopDeviceId?: string | null
): number {
  if (toolCall?.status === 'awaiting_approval') return PERMISSION_WAIT_TIMEOUT_MS
  const executableName = toolCall?.execName ?? toolCall?.name
  if (
    desktopDeviceId &&
    executableName &&
    isBackgroundDesktopToolCall(executableName, toolCall?.params)
  )
    return CLIENT_TOOL_RESULT_TIMEOUT_MS
  if (executableName === 'computer') return COMPUTER_USE_TOOL_TIMEOUT_MS
  // The user has the whole wait to answer; its waiter settles a timeout itself just after.
  if (executableName === WAIT_FOR_USER_TOOL) {
    return WAIT_FOR_USER_SECONDS * 1000 + WAIT_FOR_USER_SETTLE_HEADROOM_MS
  }
  if (executableName && isCurrentBrowserToolName(executableName)) {
    return browserToolRendererTimeoutMs(executableName, toolCall?.params)
  }
  if (
    executableName &&
    isTerminalToolName(executableName) &&
    toolCall?.params?.operation === 'run'
  ) {
    const runWaitMs = resolveRunWaitMs(toRecord(toolCall.params.args).waitSeconds)
    return Math.max(TOOL_WATCHDOG_DEFAULT_MS, runWaitMs + TERMINAL_RUN_REPORT_HEADROOM_MS)
  }
  return toolWatchdogTimeoutMs(executableName)
}

/** Room past a wait for the user for its waiter to settle the timeout and read a late answer. */
const WAIT_FOR_USER_SETTLE_HEADROOM_MS = 15_000

/**
 * Past a `terminal_run`'s wait window the desktop still captures the output and reports it. The
 * desktop holds a run for up to its requested wait, so the resume gate must not call it hung first.
 */
const TERMINAL_RUN_REPORT_HEADROOM_MS = 30_000

/**
 * Bare timeout/abort messages (AbortSignal.timeout's "The operation timed out.",
 * a DOMException's "This operation was aborted") strip everything the model
 * needs to reason about the failure. Name the tool, the elapsed time, and the
 * honest uncertainty; leave every informative message untouched.
 */
function enrichOpaqueToolError(
  message: string,
  toolName: string,
  startTimeMs: number | undefined
): string {
  if (
    !/^(the operation timed out\.?|this operation was aborted\.?|timeout|aborted)$/i.test(
      message.trim()
    )
  ) {
    return message
  }
  const elapsed = startTimeMs ? ` after ~${Math.round((Date.now() - startTimeMs) / 1000)}s` : ''
  return (
    `${toolName} timed out${elapsed} inside its handler ("${message}"). ` +
    'The operation may or may not have landed — read the affected resource back before ' +
    'retrying, and prefer a narrower invocation if this was a heavy call.'
  )
}

class ToolExecutionTimeoutError extends Error {
  constructor(toolName: string, timeoutMs: number) {
    super(
      `Tool '${toolName}' timed out after ${Math.round(timeoutMs / 1000)}s on the Sim executor. Cancellation was requested; completion is unconfirmed.`
    )
    this.name = 'ToolExecutionTimeoutError'
  }
}

/** Builds the per-call context from the turn-scoped execution context. */
export function buildToolExecutionContext(
  toolCall: Pick<
    ToolCallState,
    'id' | 'parentToolCallId' | 'params' | 'targetWorkspaceId' | 'waitTimeoutMs'
  >,
  execContext: ExecutionContext
): ExecutionContext {
  return {
    ...execContext,
    toolCallId: toolCall.id,
    ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
    ...(toolCall.waitTimeoutMs !== undefined ? { workflowRunWaitMs: toolCall.waitTimeoutMs } : {}),
    resolvedSecretTraceRegistry: execContext.resolvedSecretTraceRegistry?.forkForInputPaths([]),
    ...(toolCall.parentToolCallId ? { parentToolCallId: toolCall.parentToolCallId } : {}),
  }
}

/**
 * Bounds the chat's wait and cancels this handler when its budget expires.
 * A timeout is not proof that remote work has ended; the handler keeps owning
 * cancellation cleanup after the model-facing result has been delivered.
 */
async function executeToolWithWatchdog(
  toolCall: ToolCallState,
  toolContext: ExecutionContext,
  lifetime: ToolExecutionLifetime,
  onEvent: OrchestratorOptions['onEvent'],
  assistantAction?: { binding: AssistantActionBinding; approved: boolean }
) {
  // The frame's wire name can be a display identity (the worker's cli_* names);
  // execution always dispatches on the model's real tool name.
  const executableName = toolCall.execName ?? toolCall.name
  const now = Date.now()
  // Admission or approval can leave too little time to finish; the handler then never starts.
  if (toolStartWindowClosed(toolCall.deadlineAt, now))
    throw new Error(TOOL_DEADLINE_BEFORE_START_MESSAGE)
  const timeoutMs = capToToolDeadline(
    toolWatchdogTimeoutMs(executableName),
    toolCall.deadlineAt,
    now
  )
  const controller = new AbortController()
  lifetime.signal.throwIfAborted()
  const signal = AbortSignal.any([
    controller.signal,
    lifetime.signal,
    ...(toolContext.abortSignal ? [toolContext.abortSignal] : []),
  ])
  const executeBound = () =>
    withCopilotSpan(TraceSpan.CopilotToolRuntime, { [TraceAttr.ToolCallId]: toolCall.id }, () =>
      withToolServiceMeter(toolContext, () =>
        executeTool(executableName, toolCall.params || {}, {
          ...toolContext,
          abortSignal: signal,
        })
      )
    )
  const execute = () => {
    if (!assistantAction) return executeBound()
    if (!lifetime.owner || !toolContext.organizationId)
      throw new Error('Assistant action has no durable execution owner.')
    return withAssistantActionExecution(
      {
        userId: toolContext.userId,
        organizationId: toolContext.organizationId,
        toolCallId: toolCall.id,
        toolId: executableName,
        args: toolCall.params ?? {},
        ...assistantAction,
      },
      executeBound
    )
  }
  const execution = lifetime.hold(
    (executableName === RunCode.id || executableName === RunFunction.id) &&
      lifetime.owner &&
      toolContext.chatId &&
      (toolContext.workspaceId || toolContext.organizationId)
      ? withSandboxResourceScope(
          {
            ...lifetime.owner,
            chatId: toolContext.chatId,
            workspaceId: toolContext.workspaceId,
            organizationId: toolContext.organizationId,
            resourceAdmitted:
              toolContext.requestMode !== 'assistant' && hasCopilotResourceAdmission(toolContext),
            authority: runSecretAuthority(toolContext),
            mothershipBaseURL: toolContext.mothershipBaseURL,
          },
          signal,
          onEvent,
          execute
        )
      : execute()
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectOwnershipLoss: () => void = () => {}
  const ownershipLost = new Promise<never>((_, reject) => {
    rejectOwnershipLoss = () => reject(lifetime.signal.reason)
    lifetime.signal.addEventListener('abort', rejectOwnershipLoss, { once: true })
    if (lifetime.signal.aborted) rejectOwnershipLoss()
  })
  try {
    return await Promise.race([
      execution,
      ownershipLost,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new ToolExecutionTimeoutError(toolCall.name, timeoutMs)
          reject(error)
          controller.abort(error)
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    lifetime.signal.removeEventListener('abort', rejectOwnershipLoss)
    // Swallow the abandoned promise's eventual rejection so it can't surface
    // as an unhandled rejection after a watchdog loss.
    execution.catch(() => {})
  }
}

/**
 * What a custom source call was proposed with: its own record when it has one, which claiming it
 * checks against the person's current settings, or else a proposal made now.
 */
async function resolveCustomMcpBinding(
  toolCall: ToolCallState,
  context: StreamingContext,
  execContext: ExecutionContext
): Promise<AssistantActionBinding> {
  const recorded = await getAsyncToolCall(toolCall.id)
  const unavailable = new OrchestrationError(
    'forbidden',
    recorded?.error ?? 'This call is not available here.'
  )
  if (recorded) {
    if (!recorded.assistantAction) throw unavailable
    return recorded.assistantAction
  }
  if (!context.runId) throw unavailable
  const { binding } = await executeCopilotAssistantAction(
    { ...execContext, toolCallId: toolCall.id },
    prepareOrganizationAssistantAction,
    {
      runId: context.runId,
      toolCallId: toolCall.id,
      toolId: toolCall.execName ?? toolCall.name,
      args: toolCall.params ?? {},
    }
  )
  return binding
}

const TOOL_RESULT_LOST_MESSAGE =
  'This tool started, but its result never came back, so it was abandoned to let the conversation continue. Its outcome is unknown: it may already have taken effect, so inspect the current state before repeating it, and do not retry it automatically.'
const DESKTOP_TOOL_RESULT_LOST_MESSAGE =
  'The Sim desktop app started this action, but its result never came back (the chat view closed or the app stopped responding). Its outcome is unknown: it may already have taken effect, so inspect the current state before repeating it, and do not retry it automatically.'
/**
 * A local read the server cannot see picked up (one an older desktop reads without claiming) may
 * never have started; either way, reading changed nothing.
 */
const DESKTOP_LOCAL_READ_RESULT_MISSING_MESSAGE =
  'No result came back from the Sim desktop app for this read: it may never have started (this chat may not be open there), or its result was lost. Reading changes nothing on the user’s computer. Do not retry it in this turn; tell the user to keep this chat open in the Sim desktop app, or to ask again later.'
const UNAVAILABLE_TOOL_SETTLEMENT_MESSAGE =
  'The tool result could not be restored before the conversation resumed. Its outcome is unknown; do not retry it automatically.'

/**
 * Settles an abandoned tool with a fixed server-owned failure. Client waiters consume the same
 * sealed transport as ordinary client completions; no abandoned tool content is certified.
 * Execution ownership remains held while retained work cleans up.
 *
 * Without an explicit `failureMessage` the model learns which of two things happened: a desktop
 * call nothing claimed never started (`notStarted`), and anything else started (or could not be
 * seen starting) and lost its result (`outcomeUnknown`, `doNotRetry`).
 */
export async function failPendingToolCall(
  toolCallId: string,
  context: StreamingContext,
  execContext: ExecutionContext,
  failureMessage?: string
): Promise<void> {
  const toolCall = context.toolCalls.get(toolCallId)
  if (!toolCall || toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) return

  const desktopCall = isDesktopToolCall(toolCall.execName ?? toolCall.name, toolCall.params)
  if (failureMessage === undefined && desktopCall) {
    const settled = await settleAbandonedToolCall(toolCall, context, execContext, {
      ...desktopToolNotStarted(context.desktopDeviceId ? 'not_responding' : 'chat_not_open'),
      unclaimedOnly: true,
    })
    if (settled) return
  }
  const message =
    failureMessage ??
    (desktopCall ? await desktopResultLostMessage(toolCall) : TOOL_RESULT_LOST_MESSAGE)
  await settleAbandonedToolCall(toolCall, context, execContext, {
    message,
    data: { error: message, outcomeUnknown: true, doNotRetry: true },
    unclaimedOnly: false,
    resultLost: failureMessage === undefined,
  })
}

/**
 * Fails a call with `message` only while nothing has claimed it, so it provably never started.
 * Reports whether that applied.
 */
export async function failUnstartedToolCall(
  toolCallId: string,
  context: StreamingContext,
  execContext: ExecutionContext,
  message: string
): Promise<boolean> {
  const toolCall = context.toolCalls.get(toolCallId)
  if (!toolCall || toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) return false
  return settleAbandonedToolCall(toolCall, context, execContext, {
    message,
    data: { error: message, notStarted: true },
    unclaimedOnly: true,
  })
}

/** Fails a call Sim refuses to run, whatever its row says: it never started. */
export async function refuseToolCall(
  toolCallId: string,
  context: StreamingContext,
  execContext: ExecutionContext,
  message: string
): Promise<void> {
  const toolCall = context.toolCalls.get(toolCallId)
  if (!toolCall || toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) return
  await settleAbandonedToolCall(toolCall, context, execContext, {
    message,
    data: { error: message, notStarted: true },
    unclaimedOnly: false,
  })
}

/**
 * What a desktop call that lost its result tells the model. Only a local read can be in flight
 * without a claim (an older desktop reads without claiming), and such a read may never have
 * started; anything the desktop claimed did start.
 */
async function desktopResultLostMessage(toolCall: ToolCallState): Promise<string> {
  if (!isLocalReadToolCall(toolCall.execName ?? toolCall.name, toolCall.params))
    return DESKTOP_TOOL_RESULT_LOST_MESSAGE
  const stored = await getAsyncToolCall(toolCall.id).catch(() => null)
  return stored?.claimedBy
    ? DESKTOP_TOOL_RESULT_LOST_MESSAGE
    : DESKTOP_LOCAL_READ_RESULT_MISSING_MESSAGE
}

/**
 * Settles one abandoned tool locally once its durable failure is decided. With `unclaimedOnly`
 * it applies only while the call is still unclaimed and reports whether it did.
 */
async function settleAbandonedToolCall(
  toolCall: ToolCallState,
  context: StreamingContext,
  execContext: ExecutionContext,
  failure: {
    message: string
    data: Record<string, unknown>
    unclaimedOnly: boolean
    resultLost?: boolean
  }
): Promise<boolean> {
  const settledLocally = () =>
    Boolean(toolCall.endTime || isTerminalToolCallStatus(toolCall.status))
  const settlement = await settleToolCallFailure({
    toolCallId: toolCall.id,
    runId: context.runId,
    userId: execContext.userId,
    message: failure.message,
    data: failure.data,
    unclaimedOnly: failure.unclaimedOnly,
    settledLocally,
  })
  if (settlement === 'superseded') return true
  if (failure.unclaimedOnly && settlement !== 'settled') return false
  if (settlement !== 'settled' && settledLocally()) return true

  /** A durable winner whose waiter is still hung must not become a fabricated local success. */
  const lostSettlementRace = settlement === 'lost'
  const message =
    lostSettlementRace && failure.resultLost ? UNAVAILABLE_TOOL_SETTLEMENT_MESSAGE : failure.message
  setTerminalToolCallState(toolCall, {
    status: MothershipStreamV1ToolOutcome.error,
    output: { ...failure.data, error: message },
    error: message,
  })
  logger.error('Tool call failed', {
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    persisted: settlement === 'settled',
    lostSettlementRace,
    notStarted: failure.unclaimedOnly,
  })
  markToolResultSeen(context, toolCall.id)
  return true
}

function cancelledCompletion(message: string): AsyncCompletionSignal {
  return buildCompletionSignal({
    status: MothershipStreamV1ToolOutcome.cancelled,
    message,
    data: { cancelled: true },
  })
}

function terminalCompletionFromToolCall(toolCall: ToolCallState): AsyncCompletionSignal {
  if (toolCall.status === MothershipStreamV1ToolOutcome.cancelled) {
    return cancelledCompletion(requireToolCallError(toolCall))
  }

  if (toolCall.status === MothershipStreamV1ToolOutcome.success) {
    // getToolCallTerminalData (not raw output) so the completion signal carries
    // the model-facing/redacted result — keeps the sim_key out of every path
    // that consumes a completion, matching the error branch below.
    const data = getToolCallTerminalData(toolCall)
    return buildCompletionSignal({
      status: MothershipStreamV1ToolOutcome.success,
      message: 'Tool completed',
      ...(data !== undefined ? { data } : {}),
    })
  }

  if (toolCall.status === MothershipStreamV1ToolOutcome.skipped) {
    const data = getToolCallTerminalData(toolCall)
    return buildCompletionSignal({
      status: MothershipStreamV1ToolOutcome.success,
      message: 'Tool skipped',
      ...(data !== undefined ? { data } : {}),
    })
  }

  const terminalErrorMessage = requireToolCallError(toolCall)
  return buildCompletionSignal({
    status: MothershipStreamV1ToolOutcome.error,
    message: terminalErrorMessage,
    data: getToolCallTerminalData(toolCall),
  })
}

export async function executeToolAndReport(
  toolCallId: string,
  context: StreamingContext,
  execContext: ExecutionContext,
  options?: OrchestratorOptions
): Promise<AsyncCompletionSignal> {
  const toolCall = context.toolCalls.get(toolCallId)
  if (!toolCall)
    return buildCompletionSignal({
      status: MothershipStreamV1ToolOutcome.error,
      message: 'Tool call not found',
    })

  const argsPayload = toolCall.params
    ? (() => {
        try {
          return JSON.stringify(toolCall.params)
        } catch {
          return undefined
        }
      })()
    : undefined
  return withCopilotToolSpan(
    {
      toolName: toolCall.name,
      toolCallId: toolCall.id,
      ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
      agentName: toolCall.agentId ?? 'main',
      runId: context.runId,
      chatId: execContext.chatId,
      argsBytes: argsPayload?.length,
      argsPreview: argsPayload?.slice(0, 200),
    },
    async (otelSpan) => {
      const startedAt = Date.now()
      try {
        const completion = await withToolExecutionLifetime(toolCall.id, (lifetime) =>
          executeToolAndReportInner(toolCall, context, execContext, lifetime, options)
        )
        const durationMs = Date.now() - startedAt
        otelSpan.setAttribute(TraceAttr.ToolOutcome, completion.status)
        otelSpan.setAttribute(TraceAttr.ToolDurationMs, durationMs)
        if (completion.message) {
          otelSpan.setAttribute(
            TraceAttr.ToolOutcomeMessage,
            String(completion.message).slice(0, 500)
          )
        }
        // Durable Grafana signal for "which Sim tool is slowest" (executor=sim).
        recordSimToolMetric(
          toolCall.name,
          toolCall.agentId ?? 'main',
          completion.status,
          durationMs
        )
        return completion
      } catch (err) {
        // executeToolAndReportInner threw (infra/unexpected error, not a normal
        // 'error' completion). Still stamp the span + record the dispatch so
        // copilot.tool.* isn't silently biased toward successful calls.
        const durationMs = Date.now() - startedAt
        otelSpan.setAttribute(TraceAttr.ToolOutcome, 'error')
        otelSpan.setAttribute(TraceAttr.ToolDurationMs, durationMs)
        recordSimToolMetric(
          toolCall.name,
          toolCall.agentId ?? 'main',
          MothershipStreamV1ToolOutcome.error,
          durationMs
        )
        if (err instanceof AsyncToolCallOwnershipError) throw err
        const message = toError(err).message
        const admissionFailure =
          message === 'Tool could not start because its execution record is unavailable' ||
          message === 'Tool could not start because execution admission could not be recorded'
        await failPendingToolCall(
          toolCall.id,
          context,
          execContext,
          admissionFailure ? message : undefined
        )
        return terminalCompletionFromToolCall(toolCall)
      }
    }
  )
}

/** A refused admission can settle only a call that no controller has started. */
async function refuseUnstartedExecution(
  toolCall: ToolCallState,
  context: StreamingContext,
  execContext: ExecutionContext,
  message: string,
  options?: OrchestratorOptions
): Promise<AsyncCompletionSignal> {
  const completion = (await failUnstartedToolCall(toolCall.id, context, execContext, message))
    ? terminalCompletionFromToolCall(toolCall)
    : await observeExistingExecution(toolCall, context, execContext, options)
  if (
    completion.status === 'success' ||
    completion.status === 'error' ||
    completion.status === 'cancelled'
  )
    await options?.onEvent?.({
      type: MothershipStreamV1EventType.tool,
      payload: {
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        phase: MothershipStreamV1ToolPhase.result,
        executor: MothershipStreamV1ToolExecutor.sim,
        mode: MothershipStreamV1ToolMode.async,
        status: completion.status,
        success: completion.status === 'success',
        output: completion.data,
        ...(completion.status === 'success' ? {} : { error: completion.message }),
      },
    })
  return completion
}

/** Losing admission or refusal observes the winning controller's durable result. */
async function observeExistingExecution(
  toolCall: ToolCallState,
  context: StreamingContext,
  execContext: ExecutionContext,
  options?: OrchestratorOptions
): Promise<AsyncCompletionSignal> {
  let completion = await waitForToolConfirmation(
    toolCall.id,
    pendingToolWaitBudgetMs(toolCall, context.desktopDeviceId),
    options?.abortSignal ?? execContext.abortSignal,
    {
      ...(context.runId
        ? { executionScope: { runId: context.runId, userId: execContext.userId } }
        : {}),
      acceptStatus: (status) =>
        status === 'success' || status === 'error' || status === 'cancelled',
    }
  )
  if (
    isRecordLike(completion?.data) &&
    (Object.hasOwn(completion.data, SEALED_CLIENT_TOOL_COMPLETION_FIELD) ||
      Object.hasOwn(completion.data, SEALED_CLIENT_TOOL_PROJECTION_FIELD))
  ) {
    completion = await waitForClientToolCompletion({
      toolCallId: toolCall.id,
      runId: context.runId,
      userId: execContext.userId,
      timeoutMs: pendingToolWaitBudgetMs(toolCall, context.desktopDeviceId),
      abortSignal: options?.abortSignal ?? execContext.abortSignal,
      registry: execContext.resolvedSecretTraceRegistry,
    })
  }
  if (
    !completion ||
    (completion.status !== 'success' &&
      completion.status !== 'error' &&
      completion.status !== 'cancelled')
  )
    return buildCompletionSignal({
      status: 'running',
      message: 'Existing tool execution has no confirmed result',
    })
  setTerminalToolCallState(toolCall, {
    status: completion.status,
    ...(completion.data !== null && completion.data !== undefined
      ? { output: completion.data }
      : {}),
    ...(completion.status === 'success'
      ? {}
      : {
          error:
            completion.message ||
            (completion.status === 'cancelled' ? 'Tool cancelled' : 'Tool failed'),
        }),
  })
  return terminalCompletionFromToolCall(toolCall)
}

async function executeToolAndReportInner(
  toolCall: ToolCallState,
  context: StreamingContext,
  execContext: ExecutionContext,
  lifetime: ToolExecutionLifetime,
  options?: OrchestratorOptions
): Promise<AsyncCompletionSignal> {
  if (toolCall.status === 'executing') {
    return buildCompletionSignal({
      status: ASYNC_TOOL_STATUS.running,
      message: 'Tool already executing',
    })
  }
  if (toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) {
    return terminalCompletionFromToolCall(toolCall)
  }

  const markToolCallCancelled = (message: string) => {
    setTerminalToolCallState(toolCall, {
      status: MothershipStreamV1ToolOutcome.cancelled,
      error: message,
    })
  }
  const toolCallWasCancelled = () => toolCall.status === MothershipStreamV1ToolOutcome.cancelled

  // Loads the handler map on first use; the abort check below covers that wait.
  await ensureHandlersRegistered()
  if (abortRequested(context, execContext, options)) {
    return settleCancelled('Request aborted before tool execution')
  }

  toolCall.status = 'executing'
  let executionCall = { ...toolCall, params: structuredClone(toolCall.params ?? {}) }
  const executableName = toolCall.execName ?? toolCall.name
  let assistantAction: AssistantActionBinding | undefined
  let bindingRefusal: OrchestrationError | null = (await isToolAllowed(executableName, execContext))
    ? null
    : new OrchestrationError('forbidden', TOOL_NOT_ALLOWED_MESSAGE)
  if (bindingRefusal) {
    recordRefusedChatTool(executableName, 'CHAT_TOOL_NOT_ALLOWED', {
      ...execContext,
      toolCallId: toolCall.id,
    })
  }
  if (
    !bindingRefusal &&
    execContext.requestMode === 'assistant' &&
    execContext.organizationId &&
    isAssistantActionTool(executableName)
  ) {
    try {
      assistantAction = isCustomMcpToolId(executableName)
        ? await resolveCustomMcpBinding(toolCall, context, execContext)
        : resolveAssistantActionBinding(executableName, executionCall.params)
    } catch (error) {
      bindingRefusal = asOrchestrationError(error)
      if (!bindingRefusal || bindingRefusal.code === 'internal') throw error
    }
  }
  let admittedAssistantAction: Parameters<typeof executeToolWithWatchdog>[4]
  const record = await upsertAsyncToolCall({
    runId: context.runId,
    toolCallId: toolCall.id,
    ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
    toolName: toolCall.name,
    executableName: toolCall.execName ?? toolCall.name,
    ...(assistantAction
      ? { assistantAction, executionRetryable: assistantAction.effect === 'read' }
      : {}),
    args: toolCall.params,
    executionDeadlineAt: toDeadlineDate(toolCall.deadlineAt),
  }).catch((err) => {
    if (err instanceof AsyncToolCallOwnershipError) throw err
    throw new Error('Tool could not start because its execution record is unavailable')
  })
  /** A re-run after a takeover gets what remains of the call's first deadline, never a fresh one. */
  if (record?.executionDeadlineAt) toolCall.deadlineAt = record.executionDeadlineAt.getTime()
  if (bindingRefusal)
    return refuseUnstartedExecution(toolCall, context, execContext, bindingRefusal.message, options)
  if (context.runId) {
    let claim: SimToolExecutionClaim
    try {
      claim = await lifetime.claim(
        context.runId,
        execContext.userId,
        assistantAction
          ? (owner) =>
              executeCopilotAssistantAction(
                { ...execContext, toolCallId: toolCall.id },
                claimOrganizationAssistantAction,
                owner
              )
          : undefined
      )
    } catch (error) {
      const refusal = asOrchestrationError(error)
      if (!assistantAction || !refusal || refusal.code === 'internal') throw error
      return refuseUnstartedExecution(toolCall, context, execContext, refusal.message, options)
    }
    if (claim.outcome === 'awaiting_permission' && assistantAction) {
      const permissionOptions = options ?? {}
      await permissionOptions.onEvent?.({
        type: MothershipStreamV1EventType.tool,
        payload: {
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          arguments: toolCall.params,
          executor: MothershipStreamV1ToolExecutor.sim,
          mode: MothershipStreamV1ToolMode.async,
          phase: MothershipStreamV1ToolPhase.call,
          status: TOOL_AWAITING_APPROVAL_STATUS,
        },
      })
      return runGatedToolExecution(
        toolCall,
        toolCall.id,
        toolCall.name,
        toolCall.params,
        MothershipStreamV1ToolExecutor.sim,
        context,
        permissionOptions,
        () => {
          toolCall.status = 'pending'
          return executeToolAndReportInner(toolCall, context, execContext, lifetime, options)
        },
        permissionOptions.interactive !== false && Boolean(permissionOptions.onEvent)
      )
    }
    if (claim.outcome === 'permission_denied') {
      const cancelled = await settleCancelledIfUnstarted('Action cancelled by you')
      if (cancelled) return cancelled
    }
    if (claim.outcome === 'closed') {
      /** A call another controller already started keeps its own result, observed below. */
      const stopped = await settleCancelledIfUnstarted('Run stopped before tool admission')
      if (stopped) return stopped
    }
    // Settled as never run instead of claimed, so a crash before the handler refuses to start
    // cannot leave it recovered as an unknown outcome. Losing that settlement leaves another writer's.
    if (
      claim.outcome === 'too_late' &&
      (await failUnstartedToolCall(
        toolCall.id,
        context,
        execContext,
        TOOL_DEADLINE_BEFORE_START_MESSAGE
      ))
    )
      return terminalCompletionFromToolCall(toolCall)
    if (claim.outcome !== 'claimed')
      return observeExistingExecution(toolCall, context, execContext, options)
    executionCall = {
      ...executionCall,
      execName: claim.invocation.executableName ?? executionCall.execName,
      targetWorkspaceId:
        claim.invocation.executableName === null
          ? executionCall.targetWorkspaceId
          : (claim.invocation.targetWorkspaceId ?? undefined),
      params: claim.invocation.args,
      deadlineAt: toolCall.deadlineAt,
    }
    if (claim.invocation.assistantAction)
      admittedAssistantAction = {
        binding: claim.invocation.assistantAction,
        approved: claim.invocation.approved,
      }
  } else {
    /** A chatless one-shot has no persisted run and cannot be certified by the chat Stop API. */
    await markAsyncToolRunning(toolCall.id, 'sim-stream')
  }

  if (toolCallWasCancelled()) return settleCancelled(toolCall.error || 'Stopped by user')
  if (toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) {
    return terminalCompletionFromToolCall(toolCall)
  }

  /** The one cancel-settlement path: mark, ack the async record, publish the terminal confirmation. */
  async function settleCancelled(message: string): Promise<AsyncCompletionSignal> {
    markToolCallCancelled(message)
    const cancellationResult = toolCall.result
    markToolResultSeen(context, toolCall.id)
    await lifetime.complete(cancellationRecord(message))
    if (toolCall.result !== cancellationResult) {
      return terminalCompletionFromToolCall(toolCall)
    }
    return publishCancellation(message)
  }

  /** Cancels the call only while nothing has started it; otherwise reports nothing settled. */
  async function settleCancelledIfUnstarted(
    message: string
  ): Promise<AsyncCompletionSignal | undefined> {
    if (!(await completePendingAsyncToolCall(cancellationRecord(message)))) return undefined
    markToolCallCancelled(message)
    markToolResultSeen(context, toolCall.id)
    return publishCancellation(message)
  }

  function cancellationRecord(message: string): CompleteAsyncToolCallInput {
    return {
      toolCallId: toolCall.id,
      ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
      status: ASYNC_TOOL_STATUS.cancelled,
      result: { cancelled: true },
      error: message,
    }
  }

  function publishCancellation(message: string): AsyncCompletionSignal {
    publishTerminalToolConfirmation({
      toolCallId: toolCall.id,
      ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
      status: MothershipStreamV1ToolOutcome.cancelled,
      message,
      data: { cancelled: true },
    })
    return cancelledCompletion(message)
  }

  const executionStartedAt = Date.now()
  logger.info('Tool execution started', {
    toolCallId: toolCall.id,
    ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
    toolName: toolCall.name,
  })

  const toolExecutionContext = buildToolExecutionContext(executionCall, execContext)
  toolExecutionContext.abortSignal = AbortSignal.any([
    lifetime.signal,
    ...(toolExecutionContext.abortSignal ? [toolExecutionContext.abortSignal] : []),
  ])
  let toolRegistryMerged = false
  const mergeToolRegistry = (projectionSafe: boolean) => {
    if (!projectionSafe || toolRegistryMerged) return
    const toolRegistry = toolExecutionContext.resolvedSecretTraceRegistry
    if (!toolRegistry?.isComplete()) return
    toolRegistryMerged = true
    const parentRegistry = execContext.resolvedSecretTraceRegistry
    if (parentRegistry && toolRegistry) parentRegistry.mergeToolCallRegistry(toolRegistry)
  }

  let committedCompletion: AsyncCompletionSignal
  let publishResult: () => Promise<void>
  async function commitToolResult(input: CompleteAsyncToolCallInput): Promise<void> {
    const candidate = toolCall.result
    try {
      await lifetime.complete(input)
    } catch {
      /** A provisional local result is not a durable receipt; preserve only a competing winner. */
      if (toolCall.result !== candidate) return
      const message =
        'The tool result could not be committed. Its outcome is unknown; do not retry it automatically.'
      setTerminalToolCallState(toolCall, {
        status: MothershipStreamV1ToolOutcome.error,
        error: message,
        output: { error: message, outcomeUnknown: true, doNotRetry: true },
      })
      logger.warn('Tool result commit was not confirmed', { toolCallId: toolCall.id })
    }
  }
  try {
    let result = await executeToolWithWatchdog(
      executionCall,
      toolExecutionContext,
      lifetime,
      options?.onEvent,
      admittedAssistantAction
    )
    if (toolCallWasCancelled()) {
      return settleCancelled(toolCall.error || 'Stopped by user')
    }
    if (toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) {
      return terminalCompletionFromToolCall(toolCall)
    }
    if (abortRequested(context, execContext, options)) {
      return settleCancelled('Request aborted during tool execution')
    }
    result = await maybeWriteOutputToFile(
      executionCall.name,
      executionCall.params,
      result,
      toolExecutionContext
    )
    if (toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) {
      return terminalCompletionFromToolCall(toolCall)
    }
    if (abortRequested(context, execContext, options)) {
      return settleCancelled('Request aborted during tool post-processing')
    }
    result = await maybeWriteOutputToTable(
      executionCall.name,
      executionCall.params,
      result,
      toolExecutionContext
    )
    if (toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) {
      return terminalCompletionFromToolCall(toolCall)
    }
    if (abortRequested(context, execContext, options)) {
      return settleCancelled('Request aborted during tool post-processing')
    }
    result = await maybeWriteReadCsvToTable(
      executionCall.name,
      executionCall.params,
      result,
      toolExecutionContext
    )
    if (toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) {
      return terminalCompletionFromToolCall(toolCall)
    }
    if (abortRequested(context, execContext, options)) {
      return settleCancelled('Request aborted during tool post-processing')
    }
    const projection = inspectToolResultForCopilot(
      result,
      toolExecutionContext.resolvedSecretTraceRegistry,
      toolCall.name
    )
    const copilotResult = projection.result
    mergeToolRegistry(projection.safe)
    const modelSucceeded = copilotResult.success
    const resultSize = measureToolResultContent(result)

    if (!projection.safe) {
      // A withheld SUCCESS otherwise leaves no trace anywhere: the model just sees a bare `{success: true}` with no output.
      // The cause is what says whether a guard latched, no catalog was built,
      // or the payload itself was unprojectable — three different fixes.
      logger.warn('Tool result withheld by egress projection', {
        toolCallId: toolCall.id,
        ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
        toolName: toolCall.name,
        runtimeSucceeded: result.success,
        ...describeWithholdingCause(projection.cause),
        ...resultSize,
      })
    }

    setTerminalToolCallState(toolCall, {
      status: copilotResult.success
        ? MothershipStreamV1ToolOutcome.success
        : MothershipStreamV1ToolOutcome.error,
      ...(hasOutputValue(copilotResult) ? { output: copilotResult.output } : {}),
      ...(copilotResult.success ? {} : { error: copilotResult.error || 'Tool failed' }),
    })

    const outcomeLog = {
      toolCallId: toolCall.id,
      ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
      toolName: toolCall.name,
      durationMs: Date.now() - executionStartedAt,
      ...resultSize,
    }
    if (modelSucceeded) {
      logger.info('Tool execution succeeded', outcomeLog)
    } else {
      logger.warn('Tool execution failed', {
        ...outcomeLog,
        runtimeSucceeded: result.success,
        ...(result.effect ? { effectPhase: result.effect.phase } : {}),
        ...measureToolParams(toolCall.params),
      })
    }

    const terminalStatus = modelSucceeded
      ? MothershipStreamV1ToolOutcome.success
      : MothershipStreamV1ToolOutcome.error
    const terminalMessage = modelSucceeded ? 'Tool completed' : requireToolCallError(toolCall)
    const terminalData = getToolCallTerminalData(toolCall)
    const terminalResult = toolCall.result

    markToolResultSeen(context, toolCall.id)
    await commitToolResult({
      toolCallId: toolCall.id,
      ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
      status: modelSucceeded ? ASYNC_TOOL_STATUS.completed : ASYNC_TOOL_STATUS.failed,
      ...(terminalData !== undefined ? { result: terminalData } : {}),
      error: modelSucceeded ? null : terminalMessage,
    })
    if (toolCall.result !== terminalResult) {
      return terminalCompletionFromToolCall(toolCall)
    }
    committedCompletion = buildCompletionSignal({
      status: terminalStatus,
      message: terminalMessage,
      ...(terminalData !== undefined ? { data: terminalData } : {}),
    })
    publishResult = async () => {
      publishTerminalToolConfirmation({
        toolCallId: toolCall.id,
        ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
        status: terminalStatus,
        message: terminalMessage,
        ...(terminalData !== undefined ? { data: terminalData } : {}),
      })

      if (abortRequested(context, execContext, options)) {
        return
      }

      // A newly generated API key is intentionally included only in this
      // live/replay client event. Model-facing results and long-term chat records stay redacted.
      const clientEventOutput =
        toolCall.name === GenerateApiKey.id && modelSucceeded && hasOutputValue(copilotResult)
          ? copilotResult.output
          : toolStatusOutput(terminalData)
      const resultEvent: StreamEvent = {
        type: MothershipStreamV1EventType.tool,
        payload: {
          toolCallId: toolCall.id,
          ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
          toolName: toolCall.name,
          executor: MothershipStreamV1ToolExecutor.sim,
          mode: MothershipStreamV1ToolMode.async,
          phase: MothershipStreamV1ToolPhase.result,
          success: modelSucceeded,
          output: clientEventOutput,
          ...(modelSucceeded
            ? { status: MothershipStreamV1ToolOutcome.success }
            : { status: MothershipStreamV1ToolOutcome.error, error: terminalMessage }),
        },
      }
      await options?.onEvent?.(resultEvent)

      if (abortRequested(context, execContext, options)) {
        return
      }

      if (result.success && execContext.chatId && !abortRequested(context, execContext, options)) {
        await handleResourceSideEffects(
          toolCall.name,
          toolCall.params,
          result,
          copilotResult,
          execContext.chatId,
          options?.onEvent,
          () => abortRequested(context, execContext, options),
          {
            organizationId: execContext.organizationId,
            workspaceId: toolCall.targetWorkspaceId ?? execContext.workspaceId,
          },
          execContext.userId
        )
      }
    }
  } catch (error) {
    if (toolCall.endTime || isTerminalToolCallStatus(toolCall.status)) {
      return terminalCompletionFromToolCall(toolCall)
    }
    const thrownMessage = enrichOpaqueToolError(
      toError(error).message,
      toolCall.name,
      toolCall.startTime
    )
    const projection = inspectToolResultForCopilot(
      { success: false, error: thrownMessage },
      toolExecutionContext.resolvedSecretTraceRegistry,
      toolCall.name
    )
    const copilotError = projection.result
    mergeToolRegistry(projection.safe)
    const safeThrownMessage = copilotError.error || 'Tool failed'
    if (abortRequested(context, execContext, options)) {
      return settleCancelled('Request aborted during tool execution')
    }
    /** A write on the person's account that ran out of time may still have gone through. */
    const outcomeUnknown =
      error instanceof ToolExecutionTimeoutError &&
      admittedAssistantAction?.binding.effect === 'write'
    const failure = {
      error: safeThrownMessage,
      ...(outcomeUnknown ? { outcomeUnknown, doNotRetry: true } : {}),
    }
    setTerminalToolCallState(toolCall, {
      status: MothershipStreamV1ToolOutcome.error,
      error: safeThrownMessage,
      ...(outcomeUnknown ? { output: failure } : {}),
    })

    const terminalErrorResult = toolCall.result
    logger.error('Tool execution threw', {
      toolCallId: toolCall.id,
      ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
      toolName: toolCall.name,
      error: getSafeErrorDiagnostics(error),
      durationMs: Date.now() - executionStartedAt,
      ...measureToolParams(toolCall.params),
    })

    markToolResultSeen(context, toolCall.id)
    await commitToolResult({
      toolCallId: toolCall.id,
      ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
      status: ASYNC_TOOL_STATUS.failed,
      result: failure,
      error: toolCall.error,
    })
    if (toolCall.result !== terminalErrorResult) {
      return terminalCompletionFromToolCall(toolCall)
    }
    committedCompletion = buildCompletionSignal({
      status: MothershipStreamV1ToolOutcome.error,
      message: toolCall.error,
      data: failure,
    })
    publishResult = async () => {
      publishTerminalToolConfirmation({
        toolCallId: toolCall.id,
        ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
        status: MothershipStreamV1ToolOutcome.error,
        message: toolCall.error,
        data: failure,
      })

      const errorEvent: StreamEvent = {
        type: MothershipStreamV1EventType.tool,
        payload: {
          toolCallId: toolCall.id,
          ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
          toolName: toolCall.name,
          executor: MothershipStreamV1ToolExecutor.sim,
          mode: MothershipStreamV1ToolMode.async,
          phase: MothershipStreamV1ToolPhase.result,
          status: MothershipStreamV1ToolOutcome.error,
          success: false,
          error: toolCall.error,
          output: failure,
        },
      }
      await options?.onEvent?.(errorEvent)
    }
  }

  /** The durable result is final. Presentation failures cannot turn performed work into a retry. */
  try {
    await publishResult()
  } catch (error) {
    logger.warn('Committed tool result could not be published to the stream', {
      toolCallId: toolCall.id,
      ...(toolCall.targetWorkspaceId ? { targetWorkspaceId: toolCall.targetWorkspaceId } : {}),
      error: getSafeErrorDiagnostics(error),
    })
  }
  return committedCompletion
}
