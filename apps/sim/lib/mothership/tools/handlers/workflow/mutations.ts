import { createLogger } from '@sim/logger'
import { interruptibleSleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { filterUndefined, isPlainRecord, isRecordLike } from '@sim/utils/object'
import { createCopilotWorkspaceApiKey } from '@/lib/api-key/application/create-api-key'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { PlatformEvents } from '@/lib/core/telemetry'
import { retainSandboxExecution } from '@/lib/execution/remote-sandbox/observer'
import { messageForCopilotApplicationError } from '@/lib/mothership/application/errors'
import { executeCopilotApiKeyUseCase } from '@/lib/mothership/application/execute-api-key-use-case'
import {
  executeCopilotWorkflowUseCase,
  messageForCopilotWorkflowError,
} from '@/lib/mothership/application/execute-workflow-use-case'
import type { WorkflowToolRunningResult } from '@/lib/mothership/generated/protocol'
import type { ExecutionContext, ToolCallResult } from '@/lib/mothership/request/types'
import {
  TOOL_EFFECT_PHASE,
  type ToolCallEffect,
  type ToolEffectPhase,
} from '@/lib/mothership/tool-executor/types'
import type {
  CancelWorkflowRunParams,
  GenerateApiKeyParams,
  RunBlockParams,
  RunFromBlockParams,
  RunWorkflowParams,
  RunWorkflowUntilBlockParams,
} from '@/lib/mothership/tools/handlers/param-types'
import { requireCopilotWorkspace } from '@/lib/mothership/tools/server/workspace-scope'
import {
  boundRunResultForModel,
  presentWorkflowLogsForModel,
} from '@/lib/mothership/tools/workflow-output'
import { cancelWorkflowRun } from '@/lib/workflows/application/cancel-run'
import {
  type CopilotWorkflowRunLifecycle,
  runBlockFromCopilot,
  runFromBlockFromCopilot,
  runWorkflowFromCopilot,
  runWorkflowUntilBlockFromCopilot,
} from '@/lib/workflows/application/run-workflow-from-copilot'
import { getWorkflowExecutionLogStatus } from '@/lib/workflows/executor/execution-state'
import { hasExecutionResult, readAttemptedExecutionId } from '@/executor/utils/errors'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('WorkflowMutations')

function stripBinaryFields(value: unknown): unknown {
  if (value === null || value === undefined) return value
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(stripBinaryFields)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'base64') continue
    out[k] = stripBinaryFields(v)
  }
  return out
}

/**
 * States how far a run got, so the answer survives a result the egress boundary withholds.
 *
 * Without it a withheld run reduces to a bare success or an opaque failure and takes the
 * execution id with it, which is what left a caller unable to tell a rejected call from a
 * completed run — and with nothing to look either one up by.
 */
function executionEffect(phase: ToolEffectPhase, executionId?: string): ToolCallEffect {
  return { phase, ...(executionId ? { ids: { executionId } } : {}) }
}

/** A run refused on its own arguments, before anything could be created. */
function runRejected(error: string): ToolCallResult {
  return { success: false, error, effect: executionEffect(TOOL_EFFECT_PHASE.notAttempted) }
}

/**
 * The phase of a run whose result came back, from how that run ended.
 *
 * A result in hand means the executor reached a terminal state and recorded it, so the
 * caller can read the whole story by id — `performed`. Cancelled and paused stopped partway
 * and may have run every block, one, or none, which is exactly what `attempted` says.
 *
 * Deliberately does not separate "ran no blocks" from "ran some". Establishing that would
 * take a callback on every block of every execution in the product, and buys the caller
 * nothing it cannot get by resolving the id it was already handed.
 */
function settledPhase(status: ExecutionResultStatus): ToolEffectPhase {
  return status === 'cancelled' || status === 'paused'
    ? TOOL_EFFECT_PHASE.attempted
    : TOOL_EFFECT_PHASE.performed
}

type ExecutionResultStatus = 'completed' | 'paused' | 'cancelled' | undefined

/** `undefined`, `null`, or a keyless object: a run whose top-level output says nothing. */
function isEmptyOutput(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (isPlainRecord(value) && Object.keys(value).length === 0)
  )
}

/**
 * The last executed block's output, for a run whose own `output` came back empty.
 *
 * run_block and run_workflow_until_block stop before any Response block, so the executor's
 * top-level `output` is `{}` while the block's result sits in the final log entry — which a
 * caller read as "the block produced nothing". `outputFrom` names the block it was lifted from.
 */
function lastBlockOutput(
  logs: unknown
): { output: unknown; outputFrom: Record<string, unknown> } | undefined {
  if (!Array.isArray(logs) || logs.length === 0) return undefined
  const last = logs[logs.length - 1]
  if (!isPlainRecord(last)) return undefined
  return {
    output: last.output,
    outputFrom: filterUndefined({ blockId: last.blockId, blockName: last.blockName }),
  }
}

function buildExecutionOutput(
  result: {
    success: boolean
    metadata?: { executionId?: string }
    output?: unknown
    logs?: unknown[]
    error?: string
    status?: ExecutionResultStatus
  },
  registry: ResolvedSecretTraceRegistry | undefined,
  phase: ToolEffectPhase,
  extra?: Record<string, unknown>,
  select?: string[]
): ToolCallResult {
  const executionId = result.metadata?.executionId
  const output = stripBinaryFields(result.output)
  const logs = stripBinaryFields(result.logs)
  const lifted = isEmptyOutput(output) ? lastBlockOutput(logs) : undefined
  const error = result.success
    ? undefined
    : result.error || failedBlockError(logs) || 'Workflow execution failed'
  // A caller that names the outputs it wants gets those and nothing else: a seven-block
  // run otherwise costs ~14K chars of logs to learn one headline.
  const bounded = boundRunResultForModel(
    {
      executionId,
      success: result.success,
      ...extra,
      output: lifted ? lifted.output : output,
      ...(lifted ? { outputFrom: lifted.outputFrom } : {}),
      ...presentWorkflowLogsForModel(logs, executionId, registry, select, {
        previewLongInputs: true,
      }),
    },
    error,
    executionId,
    registry
  )
  return {
    success: result.success,
    output: bounded.data,
    error: bounded.error,
    effect: executionEffect(phase, executionId),
  }
}

/**
 * The failing block's own message when the executor result carries none — a block that
 * threw inside `run_block` otherwise reached the agent as the bare fallback and the
 * reason had to be dug out of the run log.
 */
function failedBlockError(logs: unknown): string | undefined {
  if (!Array.isArray(logs)) return undefined
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const entry = logs[index]
    if (!isRecordLike(entry)) continue
    const log = entry as Record<string, unknown>
    if (typeof log.error === 'string' && log.error.length > 0) {
      const name =
        typeof log.blockName === 'string'
          ? log.blockName
          : typeof log.blockId === 'string'
            ? log.blockId
            : 'block'
      return `${name}: ${log.error}`
    }
  }
  return undefined
}

function buildExecutionError(
  error: unknown,
  registry: ResolvedSecretTraceRegistry | undefined
): ToolCallResult {
  if (hasExecutionResult(error)) {
    return buildExecutionOutput(
      {
        ...error.executionResult,
        success: false,
        error: error.executionResult.error || 'Workflow execution failed',
      },
      registry,
      settledPhase(error.executionResult.status)
    )
  }
  logger.error('Copilot workflow execution command failed', {
    error: getSafeErrorDiagnostics(error),
  })
  /**
   * Only failures raised after dispatch carry the id, so its absence is the positive
   * statement that nothing was created rather than an admission of not knowing.
   */
  const attemptedExecutionId = readAttemptedExecutionId(error)
  return {
    success: false,
    error: messageForCopilotWorkflowError(error, 'Workflow execution failed'),
    effect: executionEffect(
      attemptedExecutionId ? TOOL_EFFECT_PHASE.attempted : TOOL_EFFECT_PHASE.notAttempted,
      attemptedExecutionId
    ),
  }
}

function resolveRunWorkflowInput(params: { workflow_input?: unknown; input?: unknown }): unknown {
  if (Object.hasOwn(params, 'workflow_input')) {
    return params.workflow_input
  }
  if (Object.hasOwn(params, 'input')) {
    return params.input
  }
  return undefined
}

function resolveRunTriggerBlockId(params: { triggerBlockId?: unknown }): string | undefined {
  return typeof params.triggerBlockId === 'string' && params.triggerBlockId.trim().length > 0
    ? params.triggerBlockId
    : undefined
}

function resolveInputFromExecutionId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function copilotRunLifecycle(context: ExecutionContext) {
  return {
    billingAttribution: context.billingAttribution,
    resolvedSecretTraceRegistry: context.resolvedSecretTraceRegistry,
    abortSignal: context.abortSignal,
    // Present only when the request handler already claimed an execution id for
    // this tool call because it is running the workflow server-side.
    ...(context.boundWorkflowExecutionId && context.toolCallId
      ? {
          boundExecution: {
            executionId: context.boundWorkflowExecutionId,
            copilotToolCallId: context.toolCallId,
          },
        }
      : {}),
  }
}

/** How often a run past its wait is re-read for its log before it is answered running. */
const RUN_LOG_POLL_MS = 1000

/**
 * How long past its wait a run's log is polled for. A run still unreadable by then (stuck in
 * preflight or startup) is held until it settles, without more reads.
 */
const RUN_LOG_POLL_LIMIT_MS = 60_000

/** Whether the run's log exists; a lookup that fails counts as not yet, so the call keeps waiting. */
async function runIsReadable(executionId: string, workflowId: string): Promise<boolean> {
  try {
    return (await getWorkflowExecutionLogStatus(executionId, workflowId)) !== undefined
  } catch (error) {
    logger.warn('Could not read a workflow tool run past its wait; still waiting on it', {
      executionId,
      error: getSafeErrorDiagnostics(error),
    })
    return false
  }
}

/**
 * Runs a workflow tool's run and answers with its result. When the call names a wait the run
 * outlasts (`workflowRunWaitMs`), it answers the run still running by the execution id it gave
 * the run, and the run goes on. The tool's execution keeps holding the run, so its lease, and a
 * Stop through the call's abort signal, reach the run until it settles.
 */
async function answerWithinWait(
  context: ExecutionContext,
  workflowId: string,
  run: (lifecycle: CopilotWorkflowRunLifecycle) => Promise<ToolCallResult>
): Promise<ToolCallResult> {
  const lifecycle = copilotRunLifecycle(context)
  const waitMs = context.workflowRunWaitMs
  if (waitMs === undefined) return run(lifecycle)
  const executionId = lifecycle.boundExecution?.executionId ?? generateId()
  const settled = run({ ...lifecycle, executionId })
  retainSandboxExecution(settled)
  const outcome: {
    current?: { ok: true; result: ToolCallResult } | { ok: false; error: unknown }
  } = {}
  const finished = settled.then(
    (result) => {
      outcome.current = { ok: true, result }
    },
    (error: unknown) => {
      outcome.current = { ok: false, error }
    }
  )
  const stopWaiting = new AbortController()
  const waited = (ms: number) => interruptibleSleep(ms, stopWaiting.signal)
  try {
    await Promise.race([finished, waited(waitMs)])
    // Answered running only once the run is readable by its id; one still starting up (or in
    // preflight) is waited on until its log exists or it settles.
    const pollUntil = Date.now() + RUN_LOG_POLL_LIMIT_MS
    let readable = false
    while (!outcome.current && !readable) {
      if (Date.now() >= pollUntil) {
        await finished
        break
      }
      readable = await runIsReadable(executionId, workflowId)
      if (!readable) await Promise.race([finished, waited(RUN_LOG_POLL_MS)])
    }
    // One macrotask lets a run that settled as its log was read deliver its result first.
    if (!outcome.current) await Promise.race([finished, waited(0)])
  } finally {
    stopWaiting.abort()
  }
  if (outcome.current?.ok === false) throw outcome.current.error
  if (outcome.current) return outcome.current.result
  logger.info('Workflow tool run outlasted its wait; answering it still running', {
    toolCallId: context.toolCallId,
    workflowId,
    executionId,
    waitMs,
  })
  const output: WorkflowToolRunningResult = {
    status: 'running',
    executionId,
    workflowId,
    message: `The run is still going after ${Math.round(waitMs / 1000)} seconds and continues in the background as execution ${executionId}.`,
  }
  return {
    success: true,
    output,
    effect: executionEffect(TOOL_EFFECT_PHASE.attempted, executionId),
  }
}

function assertWorkflowMutationNotAborted(
  context: ExecutionContext,
  message = 'Request aborted before workflow mutation could be applied.'
): void {
  if (context.abortSignal?.aborted) {
    throw new OrchestrationError('conflict', message)
  }
}

export async function executeRunWorkflow(
  params: RunWorkflowParams,
  context: ExecutionContext
): Promise<ToolCallResult> {
  try {
    const workflowId = params.workflowId || context.workflowId
    if (!workflowId) {
      return runRejected('workflowId is required')
    }

    const useDraftState = !params.useDeployedState
    const workflowInput = resolveRunWorkflowInput(params)
    return await answerWithinWait(context, workflowId, async (lifecycle) => {
      try {
        const result = await executeCopilotWorkflowUseCase(context, runWorkflowFromCopilot, {
          workflowId,
          assertedWorkspaceId: context.workspaceId,
          useDraftState,
          triggerBlockId: resolveRunTriggerBlockId(params),
          workflowInput,
          hasWorkflowInput: workflowInput !== undefined,
          sample: params.sample === true || params.useMockPayload === true,
          inputFromExecutionId: resolveInputFromExecutionId(params.inputFromExecutionId),
          lifecycle,
        })

        return buildExecutionOutput(
          result,
          context.resolvedSecretTraceRegistry,
          settledPhase(result.status),
          undefined,
          params.select
        )
      } catch (error) {
        return buildExecutionError(error, context.resolvedSecretTraceRegistry)
      }
    })
  } catch (error) {
    return buildExecutionError(error, context.resolvedSecretTraceRegistry)
  }
}

export async function executeCancelWorkflowRun(
  params: CancelWorkflowRunParams,
  context: ExecutionContext
): Promise<ToolCallResult> {
  try {
    const executionId = resolveInputFromExecutionId(params.executionId)
    if (!executionId) {
      return { success: false, error: 'executionId is required' }
    }

    assertWorkflowMutationNotAborted(
      context,
      'Request aborted before workflow run cancellation could be applied.'
    )
    const result = await executeCopilotWorkflowUseCase(context, cancelWorkflowRun, {
      runId: executionId,
      ...(context.abortSignal ? { abortSignal: context.abortSignal } : {}),
    })

    return {
      success: result.success,
      output: {
        workflowId: result.workflowId,
        executionId: result.executionId,
        durablyRecorded: result.durablyRecorded,
        locallyAborted: result.locallyAborted,
        pausedCancelled: result.pausedCancelled,
        reason: result.reason,
      },
      error: result.success ? undefined : 'Workflow run cancellation could not be completed',
    }
  } catch (error) {
    return {
      success: false,
      error: messageForCopilotWorkflowError(error, 'Failed to cancel workflow run'),
    }
  }
}

export async function executeRunWorkflowUntilBlock(
  params: RunWorkflowUntilBlockParams,
  context: ExecutionContext
): Promise<ToolCallResult> {
  try {
    const workflowId = params.workflowId || context.workflowId
    if (!workflowId) {
      return runRejected('workflowId is required')
    }
    if (!params.stopAfterBlockId) {
      return runRejected('stopAfterBlockId is required')
    }

    const useDraftState = !params.useDeployedState
    const workflowInput = resolveRunWorkflowInput(params)
    const stopAfterBlockId = params.stopAfterBlockId
    return await answerWithinWait(context, workflowId, async (lifecycle) => {
      try {
        const result = await executeCopilotWorkflowUseCase(
          context,
          runWorkflowUntilBlockFromCopilot,
          {
            workflowId,
            assertedWorkspaceId: context.workspaceId,
            useDraftState,
            triggerBlockId: resolveRunTriggerBlockId(params),
            workflowInput,
            hasWorkflowInput: workflowInput !== undefined,
            sample: params.sample === true || params.useMockPayload === true,
            inputFromExecutionId: resolveInputFromExecutionId(params.inputFromExecutionId),
            stopAfterBlockId,
            lifecycle,
          }
        )

        return buildExecutionOutput(
          result,
          context.resolvedSecretTraceRegistry,
          settledPhase(result.status),
          { stoppedAfterBlockId: stopAfterBlockId },
          params.select
        )
      } catch (error) {
        return buildExecutionError(error, context.resolvedSecretTraceRegistry)
      }
    })
  } catch (error) {
    return buildExecutionError(error, context.resolvedSecretTraceRegistry)
  }
}

export async function executeGenerateApiKey(
  params: GenerateApiKeyParams,
  context: ExecutionContext
): Promise<ToolCallResult> {
  try {
    const name = typeof params.name === 'string' ? params.name.trim() : ''
    if (!name) {
      return { success: false, error: 'name is required' }
    }
    if (name.length > 200) {
      return { success: false, error: 'API key name must be 200 characters or less' }
    }

    const workspaceId = requireCopilotWorkspace(context, params.workspaceId)
    assertWorkflowMutationNotAborted(context)

    const result = await executeCopilotApiKeyUseCase(context, createCopilotWorkspaceApiKey, {
      workspaceId,
      name,
    })
    try {
      PlatformEvents.apiKeyGenerated({ userId: context.userId, keyName: result.key.name })
    } catch (error) {
      logger.warn('Failed to capture Copilot API key analytics', {
        error: getSafeErrorDiagnostics(error),
      })
    }

    return {
      success: true,
      output: {
        id: result.key.id,
        name: result.key.name,
        key: result.key.key,
        workspaceId,
        message: `API key "${result.key.name}" created. You did NOT receive the key value — Sim reveals it to the user ONLY through the secure, copyable chip it renders where you place a <credential>{"type":"sim_key"}</credential> tag, so you MUST emit that tag now or the user can never see the key (it cannot be shown again). Never print, guess, or fabricate a value. The key authenticates calls to deployed workflow endpoints via the x-api-key header.`,
      },
    }
  } catch (error) {
    logger.error('Copilot API key creation failed', { error: getSafeErrorDiagnostics(error) })
    return {
      success: false,
      error: messageForCopilotApplicationError(error, 'Failed to create API key'),
    }
  }
}

export async function executeRunFromBlock(
  params: RunFromBlockParams,
  context: ExecutionContext
): Promise<ToolCallResult> {
  try {
    const workflowId = params.workflowId || context.workflowId
    if (!workflowId) {
      return runRejected('workflowId is required')
    }
    if (!params.startBlockId) {
      return runRejected('startBlockId is required')
    }

    const useDraftState = !params.useDeployedState
    const startBlockId = params.startBlockId
    return await answerWithinWait(context, workflowId, async (lifecycle) => {
      try {
        const result = await executeCopilotWorkflowUseCase(context, runFromBlockFromCopilot, {
          workflowId,
          variableInputs: params.variableInputs,
          assertedWorkspaceId: context.workspaceId,
          useDraftState,
          blockId: startBlockId,
          workflowInput: resolveRunWorkflowInput(params),
          sourceExecutionId: params.executionId,
          lifecycle,
        })

        return buildExecutionOutput(
          result,
          context.resolvedSecretTraceRegistry,
          settledPhase(result.status),
          { startBlockId },
          params.select
        )
      } catch (error) {
        return buildExecutionError(error, context.resolvedSecretTraceRegistry)
      }
    })
  } catch (error) {
    return buildExecutionError(error, context.resolvedSecretTraceRegistry)
  }
}

export async function executeRunBlock(
  params: RunBlockParams,
  context: ExecutionContext
): Promise<ToolCallResult> {
  try {
    const workflowId = params.workflowId || context.workflowId
    if (!workflowId) {
      return runRejected('workflowId is required')
    }
    if (!params.blockId) {
      return runRejected('blockId is required')
    }

    const useDraftState = !params.useDeployedState
    const blockId = params.blockId
    return await answerWithinWait(context, workflowId, async (lifecycle) => {
      try {
        const result = await executeCopilotWorkflowUseCase(context, runBlockFromCopilot, {
          workflowId,
          variableInputs: params.variableInputs,
          assertedWorkspaceId: context.workspaceId,
          useDraftState,
          blockId,
          workflowInput: resolveRunWorkflowInput(params),
          sourceExecutionId: params.executionId,
          lifecycle,
        })

        return buildExecutionOutput(
          result,
          context.resolvedSecretTraceRegistry,
          settledPhase(result.status),
          { blockId },
          params.select
        )
      } catch (error) {
        return buildExecutionError(error, context.resolvedSecretTraceRegistry)
      }
    })
  } catch (error) {
    return buildExecutionError(error, context.resolvedSecretTraceRegistry)
  }
}
