import { createLogger } from '@sim/logger'
import { filterUndefined, isPlainRecord } from '@sim/utils/object'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import {
  ASYNC_TOOL_CONFIRMATION_STATUS,
  type AsyncTerminalCompletionSnapshot,
  getTerminalConfirmationStatus,
  isAsyncTerminalConfirmationStatus,
  isTerminalAsyncStatus,
} from '@/lib/mothership/async-runs/lifecycle'
import { replaceTerminalAsyncToolCallResult } from '@/lib/mothership/async-runs/repository'
import { MothershipStreamV1ToolOutcome } from '@/lib/mothership/generated/mothership-stream-v1'
import {
  getToolConfirmation,
  waitForToolConfirmation,
} from '@/lib/mothership/persistence/tool-confirm'
import {
  type ClientToolUnsealFailureReason,
  SEALED_CLIENT_TOOL_PROJECTION_FIELD,
  sealProjectedClientToolCompletion,
  unsealClientToolCompletion,
  unsealClientToolContext,
  unsealProjectedClientToolCompletion,
} from '@/lib/mothership/request/tools/client-completion-seal.server'
import {
  inspectToolResultForCopilot,
  TOOL_RESULT_UNAVAILABLE_ERROR,
} from '@/lib/mothership/request/tools/resolved-secret-result'
import {
  boundRunResultForModel,
  presentWorkflowLogsForModel,
} from '@/lib/mothership/tools/workflow-output'
import {
  buildPausedWorkflowToolCompletion,
  createStructuralWorkflowToolCompletionData,
  getWorkflowToolCompletionExecutionId,
  getWorkflowToolCompletionMessage,
  getWorkflowToolLaunchError,
  WORKFLOW_TOOL_PAUSED_STATUS,
  type WorkflowToolLaunchError,
} from '@/lib/mothership/tools/workflow-tools'
import {
  getHumanPauseResumeUrl,
  getTrustedWorkflowToolExecution,
  getWorkflowExecutionCopilotToolCallId,
  getWorkflowExecutionLogStatus,
} from '@/lib/workflows/executor/execution-state'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('CopilotClientToolWaiter')

/**
 * Wait for a client-executable workflow tool to report back.
 *
 * Current browser runtime outcomes are:
 * - `success`, `error`, `cancelled`: the workflow finished in the browser
 * - `background`: the browser detached on `pagehide`, so the server should stop
 *   waiting for a foreground result
 */
async function waitForToolCompletion(
  toolCallId: string,
  timeoutMs: number | null,
  abortSignal?: AbortSignal,
  settleOverdue?: () => Promise<unknown>
): Promise<AsyncTerminalCompletionSnapshot | null> {
  const decision = await waitForToolConfirmation(toolCallId, timeoutMs, abortSignal, {
    acceptStatus: (status) =>
      status === MothershipStreamV1ToolOutcome.success ||
      status === MothershipStreamV1ToolOutcome.error ||
      status === ASYNC_TOOL_CONFIRMATION_STATUS.background ||
      status === MothershipStreamV1ToolOutcome.cancelled,
    ...(settleOverdue ? { settleOverdue } : {}),
  })
  if (decision && isAsyncTerminalConfirmationStatus(decision.status)) {
    return { ...decision, status: decision.status }
  }
  return null
}

interface WaitForClientToolCompletionOptions {
  toolCallId: string
  runId?: string
  userId: string
  /** Null for a durable human-interaction wait that ends only on answer or abort. */
  timeoutMs: number | null
  abortSignal?: AbortSignal
  registry?: ResolvedSecretTraceRegistry
  /** See `waitForToolConfirmation`: enforces the call's server-side deadlines while it waits. */
  settleOverdue?: () => Promise<unknown>
}

function getGenericCompletionMessage(status: AsyncTerminalCompletionSnapshot['status']): string {
  if (status === MothershipStreamV1ToolOutcome.success) return 'Tool completed'
  if (status === ASYNC_TOOL_CONFIRMATION_STATUS.background) return 'Tool is running in background'
  if (status === MothershipStreamV1ToolOutcome.cancelled) return 'Tool cancelled'
  return 'Tool failed'
}

function unavailableClientCompletion(
  status: AsyncTerminalCompletionSnapshot['status']
): AsyncTerminalCompletionSnapshot {
  return {
    status:
      status === MothershipStreamV1ToolOutcome.cancelled
        ? status
        : MothershipStreamV1ToolOutcome.error,
    message: TOOL_RESULT_UNAVAILABLE_ERROR,
    data: {
      error: TOOL_RESULT_UNAVAILABLE_ERROR,
      resultWithheld: true,
      outcomeUnknown: true,
      doNotRetry: true,
    },
  }
}

/**
 * Restores a client result from its sealed transport envelope,
 * projects active Secrets values, then replaces the durable row before delivery.
 */
export async function waitForClientToolCompletion({
  toolCallId,
  runId,
  userId,
  timeoutMs,
  abortSignal,
  registry,
  settleOverdue,
}: WaitForClientToolCompletionOptions): Promise<AsyncTerminalCompletionSnapshot | null> {
  const completion = await waitForToolCompletion(toolCallId, timeoutMs, abortSignal, settleOverdue)
  if (!completion) return null

  const binding = runId ? { toolCallId, runId, userId } : undefined
  if (
    isPlainRecord(completion.data) &&
    Object.hasOwn(completion.data, SEALED_CLIENT_TOOL_PROJECTION_FIELD)
  ) {
    const recovered = binding
      ? await unsealProjectedClientToolCompletion(completion.data, {
          ...binding,
          status: completion.status,
        })
      : null
    return recovered ?? unavailableClientCompletion(completion.status)
  }

  const toolRegistry = registry?.forkForInputPaths([])
  const genericMessage = getGenericCompletionMessage(completion.status)
  const registryCanImport = toolRegistry !== undefined && !toolRegistry.isPermanentlyIncomplete()
  const finishPendingActivation = toolRegistry?.beginPendingActivation()
  let content: Awaited<ReturnType<typeof unsealClientToolCompletion>> = null
  let completionFailure: ClientToolUnsealFailureReason | undefined
  let contextFailure: ClientToolUnsealFailureReason | undefined
  try {
    /**
     * A tool invoked without a run id has no binding to unseal against, which is a configuration
     * rather than a fault. Tracking whether unsealing was even attempted keeps that ordinary case
     * out of the error stream while a genuine unseal failure stays in it.
     */
    const sealingAttempted = Boolean(binding && registry && toolRegistry && registryCanImport)
    const [sealedContent, sealedContext] =
      sealingAttempted && binding && registry
        ? await Promise.all([
            unsealClientToolCompletion(completion.data, binding, (reason) => {
              completionFailure = reason
            }),
            unsealClientToolContext(completion.data, binding, registry, (reason) => {
              contextFailure = reason
            }),
          ])
        : [null, null]
    if (toolRegistry && registryCanImport) {
      if (!sealedContent || !sealedContext) {
        if (sealingAttempted) {
          /** Report the refusing guard without exposing or replacing the durable source. */
          logger.error('Client tool provenance could not be restored', {
            toolCallId,
            runId,
            ...(completionFailure ? { completionFailure } : {}),
            ...(contextFailure ? { contextFailure } : {}),
          })
        }
        toolRegistry.markIncomplete(
          sealingAttempted ? 'client-tool-seal-failed' : 'client-tool-seal-absent'
        )
      } else {
        const imported = await toolRegistry.importProvenance(sealedContext.provenance, {
          origin: 'copilotToolClient.sealedContext',
          trusted: true,
        })
        if (!imported || !sealedContext.provenance.complete) {
          toolRegistry.markIncomplete('source-provenance-incomplete', {
            origin: 'copilotToolClient.sealedContext',
          })
        } else {
          content = sealedContent
        }
      }
    }
  } catch {
    logger.error('Client tool provenance could not be restored', {
      toolCallId,
      runId,
      cause: 'unexpected-unseal-error',
    })
    toolRegistry?.markIncomplete('client-tool-seal-failed', {
      origin: 'copilotToolClient.sealedContext',
    })
  } finally {
    finishPendingActivation?.()
  }
  if (!toolRegistry?.isComplete() || !content) return unavailableClientCompletion(completion.status)

  const rawOutput: Record<string, unknown> = {
    ...(content?.message !== undefined ? { message: content.message } : {}),
    ...(content && Object.hasOwn(content, 'data') ? { data: content.data } : {}),
  }
  const succeeded = completion.status === MothershipStreamV1ToolOutcome.success
  const projection = inspectToolResultForCopilot(
    {
      success: succeeded,
      output: rawOutput,
      ...(!succeeded ? { error: content?.message ?? genericMessage } : {}),
    },
    toolRegistry
  )
  if (!projection.safe) return unavailableClientCompletion(completion.status)
  const projected = projection.result
  const projectedOutput = isPlainRecord(projected.output) ? projected.output : undefined
  const modelSucceeded = succeeded && projected.success
  const message =
    typeof projectedOutput?.message === 'string'
      ? projectedOutput.message
      : !projected.success && projected.error
        ? projected.error
        : genericMessage
  const data =
    projectedOutput && Object.hasOwn(projectedOutput, 'data') ? projectedOutput.data : undefined
  const terminalData =
    data === undefined
      ? modelSucceeded
        ? { success: true }
        : { error: message }
      : data === null && modelSucceeded
        ? { success: true, data: null }
        : data

  if (completion.status !== ASYNC_TOOL_CONFIRMATION_STATUS.background) {
    const status =
      completion.status === MothershipStreamV1ToolOutcome.success
        ? modelSucceeded
          ? 'completed'
          : 'failed'
        : completion.status === MothershipStreamV1ToolOutcome.cancelled
          ? 'cancelled'
          : 'failed'
    try {
      if (!binding) return unavailableClientCompletion(completion.status)
      const receipt = await sealProjectedClientToolCompletion({
        ...binding,
        status: modelSucceeded
          ? 'success'
          : completion.status === 'cancelled'
            ? 'cancelled'
            : 'error',
        message,
        data: terminalData,
      })
      const updated = await replaceTerminalAsyncToolCallResult({
        toolCallId,
        status,
        result: receipt,
        error: modelSucceeded ? null : message,
        expectedResult: completion.data,
      })
      if (!updated) {
        const winner = await getToolConfirmation(toolCallId)
        const recovered =
          winner && isAsyncTerminalConfirmationStatus(winner.status)
            ? await unsealProjectedClientToolCompletion(winner.data, {
                ...binding,
                status: winner.status,
              })
            : null
        return (
          recovered ??
          unavailableClientCompletion(
            winner && isAsyncTerminalConfirmationStatus(winner.status)
              ? winner.status
              : completion.status
          )
        )
      }
    } catch (error) {
      logger.warn('Failed to persist projected client tool result', {
        toolCallId,
        error: getSafeErrorDiagnostics(error),
      })
      return unavailableClientCompletion(completion.status)
    }
  }

  if (projection.safe && registry && toolRegistry?.isComplete()) {
    registry.mergeToolCallRegistry(toolRegistry)
  }

  return {
    status:
      completion.status === MothershipStreamV1ToolOutcome.success && !modelSucceeded
        ? MothershipStreamV1ToolOutcome.error
        : completion.status,
    message,
    data: terminalData,
  }
}

interface WaitForWorkflowToolCompletionOptions {
  select?: string[]
  toolCallId: string
  workflowId?: string
  timeoutMs: number
  abortSignal?: AbortSignal
  registry?: ResolvedSecretTraceRegistry
}

function structuralWorkflowCompletion(
  status: AsyncTerminalCompletionSnapshot['status'],
  workflowId?: string,
  executionId?: string,
  launchError?: WorkflowToolLaunchError
): AsyncTerminalCompletionSnapshot {
  return {
    status,
    message: launchError?.message ?? getWorkflowToolCompletionMessage(status),
    data: createStructuralWorkflowToolCompletionData(status, workflowId, executionId, launchError),
  }
}

/**
 * Restores a client-run workflow result from the bound server execution log.
 * The browser confirmation is only a wakeup and structural identity carrier.
 */
export async function waitForWorkflowToolCompletion({
  select,
  toolCallId,
  workflowId,
  timeoutMs,
  abortSignal,
  registry,
}: WaitForWorkflowToolCompletionOptions): Promise<AsyncTerminalCompletionSnapshot | null> {
  const toolRegistry = registry?.forkForInputPaths([])
  const finishPendingActivation = toolRegistry?.beginPendingActivation()
  let completion: AsyncTerminalCompletionSnapshot | null = null
  let trustedExecution: Awaited<ReturnType<typeof getTrustedWorkflowToolExecution>> = null

  try {
    completion = await waitForToolCompletion(toolCallId, timeoutMs, abortSignal)
    if (!completion) return null

    const executionId = getWorkflowToolCompletionExecutionId(completion.data)
    const launchError = getWorkflowToolLaunchError(completion.data)
    if (completion.status === ASYNC_TOOL_CONFIRMATION_STATUS.background) {
      toolRegistry?.markIncomplete('client-tool-completion-deferred')
      return structuralWorkflowCompletion(completion.status, workflowId, executionId)
    }
    if (!workflowId || !executionId) {
      toolRegistry?.markIncomplete('client-tool-completion-unidentified')
      const structuralStatus =
        completion.status === MothershipStreamV1ToolOutcome.success
          ? MothershipStreamV1ToolOutcome.error
          : completion.status
      return structuralWorkflowCompletion(structuralStatus, workflowId, executionId, launchError)
    }

    if (
      completion.status === MothershipStreamV1ToolOutcome.success &&
      isPlainRecord(completion.data) &&
      completion.data.status === WORKFLOW_TOOL_PAUSED_STATUS
    ) {
      // Re-read rather than trust the confirmation; a run resumed since then reads as finished.
      const [resumeUrl, boundToolCallId, logStatus] = await Promise.all([
        getHumanPauseResumeUrl(executionId, workflowId),
        getWorkflowExecutionCopilotToolCallId(executionId, workflowId),
        getWorkflowExecutionLogStatus(executionId, workflowId),
      ]).catch((error) => {
        logger.warn('Failed to read paused workflow tool execution', {
          toolCallId,
          workflowId,
          executionId,
          error: getSafeErrorDiagnostics(error),
        })
        return [null, undefined, undefined] as const
      })
      if (boundToolCallId === toolCallId) {
        if (resumeUrl) {
          toolRegistry?.markIncomplete('client-tool-completion-deferred')
          return buildPausedWorkflowToolCompletion(workflowId, executionId, resumeUrl)
        }
        // The person answered before this read and the resumed run has no result yet.
        if (logStatus !== undefined && !isTerminalAsyncStatus(logStatus)) {
          toolRegistry?.markIncomplete('client-tool-completion-deferred')
          return structuralWorkflowCompletion(
            ASYNC_TOOL_CONFIRMATION_STATUS.background,
            workflowId,
            executionId
          )
        }
      }
    }

    try {
      trustedExecution = await getTrustedWorkflowToolExecution(executionId, workflowId, toolCallId)
    } catch (error) {
      logger.warn('Failed to restore bound workflow tool execution', {
        toolCallId,
        workflowId,
        executionId,
        error: getSafeErrorDiagnostics(error),
      })
    }

    if (!trustedExecution) {
      toolRegistry?.markIncomplete('client-tool-execution-untrusted')
      return structuralWorkflowCompletion(completion.status, workflowId, executionId)
    }

    if (!trustedExecution.contentAvailable) {
      toolRegistry?.markIncomplete('client-tool-content-unavailable')
      return structuralWorkflowCompletion(
        getTerminalConfirmationStatus(trustedExecution.status),
        workflowId,
        executionId
      )
    }

    if (
      !toolRegistry ||
      toolRegistry.isPermanentlyIncomplete() ||
      !trustedExecution.provenance.complete
    ) {
      if (!trustedExecution.provenance.complete)
        toolRegistry?.markIncomplete('source-provenance-incomplete', {
          origin: 'copilotToolClient.workflowExecution',
        })
      return structuralWorkflowCompletion(
        getTerminalConfirmationStatus(trustedExecution.status),
        workflowId,
        executionId
      )
    }

    try {
      const imported = await toolRegistry.importCrossingProvenance(
        trustedExecution.provenance,
        {
          ...(Object.hasOwn(trustedExecution, 'finalOutput')
            ? { finalOutput: trustedExecution.finalOutput }
            : {}),
          blockLogs: trustedExecution.blockLogs,
          ...(trustedExecution.error !== undefined ? { error: trustedExecution.error } : {}),
        },
        { trusted: true }
      )
      if (!imported)
        toolRegistry.markIncomplete('value-provenance-import-failed', {
          origin: 'copilotToolClient.workflowExecution',
        })
    } catch (error) {
      toolRegistry.markIncomplete('value-provenance-import-failed', {
        origin: 'copilotToolClient.workflowExecution',
      })
      logger.warn('Failed to import bound workflow provenance', {
        toolCallId,
        workflowId,
        executionId,
        error: getSafeErrorDiagnostics(error),
      })
    }
  } finally {
    finishPendingActivation?.()
  }

  if (!completion || !trustedExecution || !workflowId) return completion

  const executionId = trustedExecution.executionId
  const status = getTerminalConfirmationStatus(trustedExecution.status)
  const genericMessage = getWorkflowToolCompletionMessage(status)
  const runError =
    status !== MothershipStreamV1ToolOutcome.success
      ? (trustedExecution.error ?? genericMessage)
      : undefined
  const { data: rawData, error } = boundRunResultForModel(
    {
      success: status === MothershipStreamV1ToolOutcome.success,
      workflowId,
      executionId,
      ...(Object.hasOwn(trustedExecution, 'finalOutput')
        ? { output: trustedExecution.finalOutput }
        : {}),
      // Built from raw logs before projection, matching the server handler's presentation.
      ...presentWorkflowLogsForModel(trustedExecution.blockLogs, executionId, toolRegistry, select),
      ...(trustedExecution.error !== undefined ? { error: trustedExecution.error } : {}),
      ...(status === MothershipStreamV1ToolOutcome.cancelled
        ? { reason: 'user_cancelled', cancelledByUser: true }
        : {}),
    },
    runError,
    executionId,
    toolRegistry
  )
  const projection = inspectToolResultForCopilot(
    {
      success: status === MothershipStreamV1ToolOutcome.success,
      output: rawData,
      ...(error !== undefined ? { error } : {}),
    },
    toolRegistry
  )
  const projected = projection.result
  const projectedData = isPlainRecord(projected.output) ? projected.output : {}
  // Log fields go last, where they have always been, ahead of the structural fields.
  const { logs, selected, logsOmitted, ...projectedFields } = projectedData
  const data = {
    ...projectedFields,
    ...filterUndefined({ logs, selected, logsOmitted }),
    ...createStructuralWorkflowToolCompletionData(status, workflowId, executionId),
  }
  const message =
    status === MothershipStreamV1ToolOutcome.success
      ? genericMessage
      : Object.hasOwn(projected, 'output') && projected.error
        ? projected.error
        : genericMessage

  try {
    const updated = await replaceTerminalAsyncToolCallResult({
      toolCallId,
      status: trustedExecution.status,
      result: data,
      error: status === MothershipStreamV1ToolOutcome.success ? null : message,
    })
    if (!updated) {
      logger.warn('Bound workflow tool row was no longer terminal during safe payload update', {
        toolCallId,
        workflowId,
        executionId,
      })
    }
  } catch (error) {
    logger.warn('Failed to persist projected workflow tool result', {
      toolCallId,
      workflowId,
      executionId,
      error: getSafeErrorDiagnostics(error),
    })
  }

  if (projection.safe && registry && toolRegistry?.isComplete()) {
    registry.mergeToolCallRegistry(toolRegistry)
  }

  return { status, message, data }
}
