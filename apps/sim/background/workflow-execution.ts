import { trace } from '@opentelemetry/api'
import {
  parsePrincipal,
  type SerializedPrincipalV1,
  type WorkflowExecutionPrincipal,
} from '@sim/auth/principal'
import { createLogger, runWithRequestContext } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { task, timeout } from '@trigger.dev/sdk'
import {
  refreshExecutionSlotExpiry,
  releaseExecutionSlot,
} from '@/lib/billing/calculations/usage-reservation'
import {
  assertBillingAttributionSnapshot,
  type BillingAttributionSnapshot,
} from '@/lib/billing/core/attribution'
import { getDeterministicAdmissionRejectionCode } from '@/lib/core/admission/rejection'
import { isReservationHeadroomDenial } from '@/lib/core/admission/transient-failure'
import { buildRecordedJobFailureResult } from '@/lib/core/async-jobs/recorded-failure'
import type { AsyncExecutionCorrelation } from '@/lib/core/async-jobs/types'
import type { ExecutionScope } from '@/lib/core/errors/execution-scope-deleted'
import { logFailureOnce } from '@/lib/core/errors/failure-log'
import {
  capExecutionTimeoutMs,
  createTimeoutAbortController,
  ExecutionTimeoutError,
  getAsyncExecutionTimeoutForBillingAttribution,
  getExecutionDeadlineAt,
  getTimeoutErrorMessage,
  RESERVATION_TTL_BUFFER_MS,
} from '@/lib/core/execution-limits'
import { guardExecutionMemory } from '@/lib/core/execution-limits/memory'
import type { RequestAttribution } from '@/lib/core/utils/request-attribution'
import { withDatabaseReadRetry } from '@/lib/db/read-retry'
import {
  isWorkflowStateRejection,
  type PreprocessExecutionError,
  preprocessExecution,
  RATE_LIMIT_EXCEEDED_CODE,
} from '@/lib/execution/preprocessing'
import { LoggingSession } from '@/lib/logs/execution/logging-session'
import { buildTraceSpans } from '@/lib/logs/execution/trace-spans/trace-spans'
import { cleanupExecutionBase64Cache } from '@/lib/uploads/utils/user-file-base64.server'
import { executeWorkflowCore } from '@/lib/workflows/executor/execution-core'
import { getExecutionStateForWorkflow } from '@/lib/workflows/executor/execution-state'
import { handlePostExecutionPauseState } from '@/lib/workflows/executor/pause-persistence'
import {
  isRecordedWorkflowFailure,
  resolveDeletedExecutionScope,
} from '@/lib/workflows/executor/recorded-failure'
import {
  loadDeployedWorkflowState,
  loadWorkflowDeploymentVersionState,
  resolveDeployedRunVariables,
} from '@/lib/workflows/persistence/utils'
import { WORKFLOW_EXECUTION_CONCURRENCY_LIMIT } from '@/background/concurrency-limits'
import { ExecutionSnapshot } from '@/executor/execution/snapshot'
import type { ExecutionMetadata } from '@/executor/execution/types'
import { hasExecutionResult } from '@/executor/utils/errors'
import type { ResolvedSecretTraceProvenanceV1 } from '@/executor/utils/resolved-secret-trace-registry'
import type { CoreTriggerType } from '@/stores/logs/filters/types'

const logger = createLogger('TriggerWorkflowExecution')
const LEGACY_WORKFLOW_JOB_SESSION_ID = 'legacy-queued-workflow'

export function buildWorkflowCorrelation(
  payload: WorkflowExecutionJobPayload
): AsyncExecutionCorrelation {
  const executionId = payload.executionId || generateId()
  const requestId = payload.requestId || payload.correlation?.requestId || executionId.slice(0, 8)
  const triggerBlockId = payload.triggerBlockId || payload.correlation?.triggerBlockId
  const restartedFromRunId =
    payload.runFromBlock?.sourceExecutionId || payload.correlation?.restartedFromRunId

  return {
    executionId,
    requestId,
    source: 'workflow',
    workflowId: payload.workflowId,
    ...(payload.correlation?.copilotToolCallId
      ? { copilotToolCallId: payload.correlation.copilotToolCallId }
      : {}),
    triggerType: payload.triggerType || payload.correlation?.triggerType || 'api',
    ...(triggerBlockId ? { triggerBlockId } : {}),
    ...(restartedFromRunId ? { restartedFromRunId } : {}),
  }
}

/**
 * A queued restart from a block. Only ids ride the payload: the worker reloads
 * the source run's saved state, which can be far larger than a job payload.
 */
export interface QueuedRunFromBlock {
  startBlockId: string
  sourceExecutionId: string
}

export type WorkflowExecutionPayload = {
  workflowId: string
  principal: SerializedPrincipalV1
  userId: string
  billingAttribution: BillingAttributionSnapshot
  workspaceId: string
  input?: any
  triggerType?: CoreTriggerType
  triggerBlockId?: string
  executionId?: string
  requestId?: string
  correlation?: AsyncExecutionCorrelation
  metadata?: Record<string, any>
  callChain?: string[]
  /** Who queued the run, restored into the job's context so its events stay attributed. */
  attribution?: RequestAttribution
  executionMode?: 'sync' | 'stream' | 'async'
  /** Upstream preprocessing already consumed rate-limit quota and owns the usage reservation. */
  admissionCompleted?: boolean
  /** Optional trusted cap already resolved by the async API admission boundary. */
  executionTimeoutMs?: number
  /** Authenticated input provenance validated by the workflow execution boundary. */
  trustedInitialResolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
  /**
   * Identity decisions the enqueuing surface already made. They must ride the
   * payload because the worker has no request to re-derive them from, and a
   * queued run that dropped them would resolve its personal variables as the
   * workflow owner while still authorizing workspace variables as the actor.
   */
  enforceCredentialAccess?: boolean
  isPublicApiAccess?: boolean
  /**
   * Deployment version validated by the enqueuing use case. Only the id rides the
   * payload; jobs queued without it run the active deployment.
   */
  pinnedDeploymentVersionId?: string
  /** Validated by the enqueuing use case against the version the job runs. */
  runFromBlock?: QueuedRunFromBlock
}

type LegacyWorkflowExecutionPayload = Omit<WorkflowExecutionPayload, 'principal'> & {
  /** Jobs queued before execution principals were introduced omit this field. */
  principal?: undefined
}

type WorkflowExecutionJobPayload = WorkflowExecutionPayload | LegacyWorkflowExecutionPayload

/**
 * Whether a preprocessing rejection is an outcome of the workflow's or account's state rather
 * than a fault. A workflow-state rejection writes no execution log, so it completes at once. A
 * quota or account rejection (exhausted usage, spent headroom, rate limit, suspended account)
 * writes one, so it completes only once that log is saved; an unsaved one (an outage) still fails
 * the job and alerts. A retryable rejection and every other failure fail the job.
 */
function isNonFaultPreprocessingRejection(
  rejection: PreprocessExecutionError,
  rejectionLogged: boolean
): boolean {
  if (rejection.retryable === true) return false
  if (isWorkflowStateRejection(rejection)) return true
  const quotaRejection =
    getDeterministicAdmissionRejectionCode(rejection) !== undefined ||
    isReservationHeadroomDenial(rejection) ||
    rejection.code === RATE_LIMIT_EXCEEDED_CODE
  return quotaRejection && rejectionLogged
}

/** Completes the job with a failure already in the execution log, keeping it on the run's span. */
function completeWithRecordedFailure(workflowId: string, executionId: string, error: unknown) {
  const failure = toError(error)
  trace.getActiveSpan()?.recordException(failure)
  return buildRecordedJobFailureResult({ workflowId, executionId, error: failure.message })
}

function requireLegacyWorkflowJobString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Legacy workflow job ${field} must be a non-empty string`)
  }
  return value
}

/** Restores only the actor decision recorded by the pre-principal queue payload. */
function parseWorkflowJobPrincipal(
  payload: WorkflowExecutionJobPayload
): WorkflowExecutionPrincipal {
  if (payload.principal !== undefined) return parsePrincipal(payload.principal)
  const workflowId = requireLegacyWorkflowJobString(payload.workflowId, 'workflowId')
  const workspaceId = requireLegacyWorkflowJobString(payload.workspaceId, 'workspaceId')
  if (payload.enforceCredentialAccess === true) {
    return {
      kind: 'session',
      userId: requireLegacyWorkflowJobString(payload.userId, 'userId'),
      sessionId: LEGACY_WORKFLOW_JOB_SESSION_ID,
    }
  }
  return { kind: 'system', serviceId: 'internal', workspaceId, workflowId }
}

/**
 * The source run's saved state for a queued restart. Read when the job runs, so a
 * source whose state is gone by then fails this run rather than starting it bare.
 */
async function loadQueuedRunFromBlock(queued: QueuedRunFromBlock, workflowId: string) {
  const sourceSnapshot = await withDatabaseReadRetry(
    () => getExecutionStateForWorkflow(queued.sourceExecutionId, workflowId),
    { label: 'loadRunFromBlockSource' }
  )
  if (!sourceSnapshot) {
    throw new Error('The run this retry restarts from no longer has saved state')
  }
  return { ...queued, sourceSnapshot }
}

/**
 * Background workflow execution job
 * @see preprocessExecution For detailed information on preprocessing checks
 * @see executeWorkflowCore For the core workflow execution logic
 */
export async function executeWorkflowJob(
  payload: WorkflowExecutionJobPayload,
  externalAbortSignal?: AbortSignal
) {
  const workflowId = payload.workflowId
  const correlation = buildWorkflowCorrelation(payload)
  const executionId = correlation.executionId
  const requestId = correlation.requestId
  let principal
  let billingAttribution: BillingAttributionSnapshot
  try {
    principal = parseWorkflowJobPrincipal(payload)
    billingAttribution = assertBillingAttributionSnapshot(payload.billingAttribution)
    if (
      billingAttribution.actorUserId !== payload.userId ||
      billingAttribution.workspaceId !== payload.workspaceId
    ) {
      throw new Error('Workflow job billing attribution does not match its actor and workspace')
    }
  } catch (error) {
    await releaseExecutionSlot(executionId)
    throw error
  }

  const timeoutController = createTimeoutAbortController(
    capExecutionTimeoutMs(
      getAsyncExecutionTimeoutForBillingAttribution(billingAttribution),
      payload.executionTimeoutMs
    ),
    externalAbortSignal
  )

  try {
    const executionDeadlineAt = getExecutionDeadlineAt(timeoutController.signal)?.getTime()
    let admissionCompleted = payload.admissionCompleted === true
    if (admissionCompleted && executionDeadlineAt !== undefined) {
      admissionCompleted = await refreshExecutionSlotExpiry(
        executionId,
        executionDeadlineAt + RESERVATION_TTL_BUFFER_MS
      )
      if (!admissionCompleted) {
        logger.warn('Queued workflow reservation expired; repeating usage admission', {
          workflowId,
          executionId,
        })
      }
    }

    return await runWithRequestContext({ requestId, ...payload.attribution }, async () => {
      logger.info(`Starting workflow execution job: ${workflowId}`, {
        requestId,
        userId: payload.userId,
        triggerType: payload.triggerType,
        executionId,
      })

      const triggerType = (correlation.triggerType || 'api') as CoreTriggerType
      const loggingSession = new LoggingSession(workflowId, executionId, triggerType, requestId)
      if (correlation.copilotToolCallId) {
        loggingSession.setTrustedExecutionCorrelation(correlation)
      }
      loggingSession.setExecutionDeadlineAt(getExecutionDeadlineAt(timeoutController.signal))
      let preprocessingRejection: PreprocessExecutionError | undefined

      try {
        const preprocessResult = await preprocessExecution({
          workflowId: payload.workflowId,
          userId: payload.userId,
          triggerType: triggerType,
          executionId: executionId,
          requestId: requestId,
          checkRateLimit: !admissionCompleted,
          checkDeployment: true,
          skipUsageLimits: admissionCompleted,
          loggingSession: loggingSession,
          triggerData: { correlation },
          billingAttribution,
          executionType: 'async',
          executionDeadlineAt,
        })

        if (!preprocessResult.success) {
          logger.error(`Preprocessing failed: ${preprocessResult.error?.message}`, {
            requestId,
            workflowId,
            statusCode: preprocessResult.error?.statusCode,
          })
          preprocessingRejection = preprocessResult.error

          throw new Error(preprocessResult.error?.message || 'Preprocessing failed')
        }

        const actorUserId = preprocessResult.actorUserId!
        const workspaceId = preprocessResult.workflowRecord?.workspaceId
        if (!workspaceId) {
          throw new Error(`Workflow ${workflowId} has no associated workspace`)
        }

        logger.info(`Preprocessing passed. Using actor: ${actorUserId}`, { requestId })

        const workflow = preprocessResult.workflowRecord!
        /**
         * The version this run executes, loaded once: the core runs this same version's
         * blocks, so a deploy landing mid-setup cannot pair one version's variables with
         * another's graph. A pinned version runs with only its own snapshot, as a sync run
         * of it does, never the editor's current variables.
         */
        const pinnedDeploymentVersionId = payload.pinnedDeploymentVersionId
        const deployedState = await withDatabaseReadRetry(
          () =>
            pinnedDeploymentVersionId
              ? loadWorkflowDeploymentVersionState(
                  workflowId,
                  pinnedDeploymentVersionId,
                  workspaceId
                )
              : loadDeployedWorkflowState(workflowId, workspaceId),
          { label: 'loadDeployedRunState' }
        )

        const metadata: ExecutionMetadata = {
          requestId,
          executionId,
          workflowId,
          workspaceId,
          userId: actorUserId,
          principal,
          billingAttribution: preprocessResult.billingAttribution,
          sessionUserId: undefined,
          workflowUserId: workflow.userId,
          triggerType: payload.triggerType || 'api',
          triggerBlockId: payload.triggerBlockId,
          useDraftState: false,
          pinnedDeploymentVersionId: deployedState.deploymentVersionId,
          startTime: new Date().toISOString(),
          isClientSession: false,
          enforceCredentialAccess: payload.enforceCredentialAccess ?? false,
          isPublicApiAccess: payload.isPublicApiAccess ?? false,
          callChain: payload.callChain,
          correlation,
          executionMode: payload.executionMode ?? 'async',
        }

        const snapshot = new ExecutionSnapshot(
          metadata,
          workflow,
          payload.input,
          pinnedDeploymentVersionId
            ? (deployedState.variables ?? {})
            : resolveDeployedRunVariables(deployedState, workflow.variables),
          []
        )

        const runFromBlock = payload.runFromBlock
          ? await loadQueuedRunFromBlock(payload.runFromBlock, workflowId)
          : undefined

        const result = await executeWorkflowCore({
          snapshot,
          callbacks: {},
          loggingSession,
          includeFileBase64: true,
          base64MaxBytes: undefined,
          abortSignal: timeoutController.signal,
          trustedInitialResolvedSecretTraceProvenance:
            payload.trustedInitialResolvedSecretTraceProvenance,
          ...(runFromBlock ? { runFromBlock } : {}),
        })

        let timeoutError: ExecutionTimeoutError | undefined
        if (
          result.status === 'cancelled' &&
          timeoutController.isTimedOut() &&
          timeoutController.timeoutMs
        ) {
          const timeoutErrorMessage = getTimeoutErrorMessage(timeoutController.timeoutMs)
          logger.info('Workflow execution timed out', {
            requestId,
            timeoutMs: timeoutController.timeoutMs,
          })
          await loggingSession.markAsFailed(timeoutErrorMessage)
          timeoutError = new ExecutionTimeoutError(timeoutErrorMessage)
        } else {
          await handlePostExecutionPauseState({ result, workflowId, executionId, loggingSession })
        }

        await loggingSession.waitForPostExecution()

        if (timeoutError) throw timeoutError

        logger.info(`Workflow execution completed: ${workflowId}`, {
          requestId,
          success: result.success,
          executionTime: result.metadata?.duration,
          executionId,
        })

        return {
          success: result.success,
          workflowId: payload.workflowId,
          executionId,
          output: result.output,
          executedAt: new Date().toISOString(),
          metadata: payload.metadata,
        }
      } catch (error: unknown) {
        logFailureOnce(logger, 'Workflow execution failed', error, {
          metadata: () => ({
            requestId,
            workflowId,
            ...loggingSession.projectDiagnosticError(error),
          }),
          executionId,
        })

        const completeWithDeletedScope = (scope: ExecutionScope) => {
          logger.info(`Workflow execution ended: its ${scope} was deleted`, {
            requestId,
            workflowId,
            executionId,
          })
          return completeWithRecordedFailure(workflowId, executionId, error)
        }

        // Checked before the timeout: a deleted scope leaves nobody to alert about a slow run.
        const deletedScope = await resolveDeletedExecutionScope(error, loggingSession)
        if (deletedScope) return completeWithDeletedScope(deletedScope)

        if (error instanceof ExecutionTimeoutError) throw error

        // A failure core already recorded is the workflow's outcome, not a job fault; a run past
        // its deadline (checked after the await, which can outlast it) still fails the job.
        if (await isRecordedWorkflowFailure(error, executionId, loggingSession)) {
          if (timeoutController.isTimedOut()) throw error
          return completeWithRecordedFailure(workflowId, executionId, error)
        }

        const executionResult = hasExecutionResult(error) ? error.executionResult : undefined
        const { traceSpans } = executionResult
          ? buildTraceSpans(executionResult)
          : { traceSpans: [] }

        await loggingSession.safeCompleteWithError({
          error: {
            message: toError(error).message,
            stackTrace: error instanceof Error ? error.stack : undefined,
          },
          traceSpans,
          executionState: executionResult?.executionState,
        })

        const scopeDeletedOnCompletion = loggingSession.getDeletedScope()
        if (scopeDeletedOnCompletion) return completeWithDeletedScope(scopeDeletedOnCompletion)

        if (
          preprocessingRejection &&
          isNonFaultPreprocessingRejection(preprocessingRejection, loggingSession.hasCompleted())
        ) {
          return completeWithRecordedFailure(workflowId, executionId, error)
        }

        throw error
      } finally {
        void cleanupExecutionBase64Cache(executionId)
      }
    })
  } finally {
    timeoutController.cleanup()
  }
}

export const workflowExecutionTask = task({
  id: 'workflow-execution',
  maxDuration: timeout.None,
  machine: 'medium-2x',
  queue: {
    concurrencyLimit: WORKFLOW_EXECUTION_CONCURRENCY_LIMIT,
  },
  run: guardExecutionMemory((payload: WorkflowExecutionJobPayload, signal: AbortSignal) =>
    executeWorkflowJob(payload, signal)
  ),
})
