import { db, dbFor } from '@sim/db'
import {
  organization,
  usageLog,
  user as userTable,
  workflow,
  workflowExecutionLogs,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import {
  describeError,
  getErrorMessage,
  getPostgresConstraintName,
  getPostgresErrorCode,
} from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { filterUndefined, isRecordLike } from '@sim/utils/object'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { markFinishedRunsDirty } from '@/lib/billing/activity-rollup/marks'
import { checkUsageStatus as checkResolvedUsageStatus } from '@/lib/billing/calculations/usage-monitor'
import { type BillingAttributionSnapshot, toBillingContext } from '@/lib/billing/core/attribution'
import { runCapEnforcement } from '@/lib/billing/core/mid-run-usage'
import { readSoftGateUsageCost } from '@/lib/billing/core/reporting-usage-cache'
import { releaseSpendHold } from '@/lib/billing/core/spend-holds'
import {
  getHighestPriorityPersonalSubscription,
  getHighestPrioritySubscription,
} from '@/lib/billing/core/subscription'
import { getOrgUsageLimit, maybeSendUsageThresholdEmail } from '@/lib/billing/core/usage'
import {
  type BillingContext,
  deriveBillingContext,
  type ModelUsageMetadata,
  recordUsage,
  stableEventKey,
} from '@/lib/billing/core/usage-log'
import { resolveEffectivePiiRedaction } from '@/lib/billing/retention'
import { isTrialingSubscription } from '@/lib/billing/subscriptions/utils'
import { checkAndBillPayerOverageThreshold } from '@/lib/billing/threshold-billing'
import { isBillingEnabled, isHosted } from '@/lib/core/config/env-flags'
import { FOREIGN_KEY_VIOLATION } from '@/lib/core/errors/database-query-error'
import {
  type ExecutionScope,
  ExecutionScopeDeletedError,
} from '@/lib/core/errors/execution-scope-deleted'
import { isExecutionMemoryHigh } from '@/lib/core/execution-limits/memory'
import { redactApiKeys } from '@/lib/core/security/redaction'
import { filterForDisplay } from '@/lib/core/utils/display-filters'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import {
  collectLargeValueReferenceKeys,
  replaceLargeValueReferenceKeysWithClient,
} from '@/lib/execution/payloads/large-value-metadata'
import type { PiiMaskMemo } from '@/lib/guardrails/mask-client'
import { getJsonByteSize } from '@/lib/logs/execution/json-byte-size'
import { redactLargeValueRefs } from '@/lib/logs/execution/pii-large-values'
import { type RedactablePayload, redactPIIFromExecution } from '@/lib/logs/execution/pii-redaction'
import {
  clearProgressMarkers,
  type ExecutionProgressMarkers,
  getProgressMarkers,
  pickLatestCompletedMarker,
  pickLatestStartedMarker,
} from '@/lib/logs/execution/progress-markers'
import { snapshotService } from '@/lib/logs/execution/snapshot/service'
import { traceSpansHaveHandledErrors } from '@/lib/logs/execution/trace-spans/handled-errors'
import {
  stripLegacyToolCallContent,
  stripModelToolCallArguments,
  summarizeTraceSpansWithoutIo,
} from '@/lib/logs/execution/trace-spans/summarize'
import { traceSpansIndicateFailure } from '@/lib/logs/execution/trace-spans/trace-spans'
import {
  copyTraceSpansWithoutCosts,
  externalizeExecutionData,
  materializeExecutionData,
  SECRET_PROJECTION_VERSION,
  TRACE_STORE_REF_KEY,
} from '@/lib/logs/execution/trace-store'
import type {
  BlockOutputData,
  CompletedWorkflowExecutionLog,
  ExecutionEnvironment,
  ExecutionFinalizationPath,
  ExecutionTrigger,
  TraceSpan,
  WorkflowExecutionLog,
  WorkflowState,
} from '@/lib/logs/types'
import { emitExecutionCompletedEvent } from '@/lib/workspace-events/emitter'
import { isLiveExecutionState } from '@/executor/execution/snapshot-serializer'
import type { SerializableExecutionState } from '@/executor/execution/types'

const logger = createLogger('ExecutionLogger')

/**
 * Execution-log persistence (reads and writes on `workflow_execution_logs`,
 * including the completion transaction) runs on the dedicated exec pool.
 * Billing/usage-ledger work stays on the global `db`.
 */
const execDb = dbFor('exec')
const MAX_EXECUTION_DATA_BYTES = 3 * 1024 * 1024
const EXECUTION_DATA_SIZE_PROBE_LIMIT = MAX_EXECUTION_DATA_BYTES + 1
const MAX_TRACE_IO_BYTES = 8 * 1024
const MAX_WORKFLOW_VALUE_BYTES = 512 * 1024
const EXECUTION_LOG_STATEMENT_TIMEOUT_MS = 30_000
const EXECUTION_LOG_LOCK_TIMEOUT_MS = 3_000
const EXECUTION_LOG_IDLE_TIMEOUT_MS = 5_000
// Bounds the wait for the per-execution usage-reconcile advisory lock. Generous
// (favor waiting over dropping a charge); only trips on a pathological lock hold.
const USAGE_RECONCILE_LOCK_TIMEOUT_MS = 10_000
/** The log's snapshot foreign key as Postgres names it (identifiers are cut at 63 bytes). */
const STATE_SNAPSHOT_FOREIGN_KEY = 'workflow_execution_logs_state_snapshot_id_workflow_execution_sn'

type ExecutionData = WorkflowExecutionLog['executionData']

/** What one completion boundary wrote to the usage ledger. */
interface ExecutionUsageRecording {
  /** Billable cost recorded at this boundary — the increment, not the run total. */
  recordedIncrement: number
  /** Whether the ledger write also set `cost_total` to the exact reconciled sum. */
  costTotalRefined: boolean
  /** Whether the ledger holds everything the run owes; false when the ledger write failed. */
  ledgerCurrent: boolean
}

const NO_USAGE_RECORDED: ExecutionUsageRecording = {
  recordedIncrement: 0,
  costTotalRefined: false,
  ledgerCurrent: true,
}

/**
 * The payer's usage before a boundary records its increment, read for the threshold
 * email so usage after = before + increment never counts the boundary twice.
 */
type UsageThresholdEmailContext =
  | {
      scope: 'user'
      userId: string
      userEmail: string
      userName: string | null
      planName: string
      periodStart: Date
      before: Awaited<ReturnType<typeof checkResolvedUsageStatus>>
      /** Set during a free trial, whose allowance is fixed until it ends. */
      trialEnd: Date | null
    }
  | {
      scope: 'organization'
      organizationId: string
      planName: string
      periodStart: Date
      orgLimit: number
      orgUsageBefore: number
    }

function describeValue(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (Array.isArray(value)) return `array with ${value.length} items`
  if (typeof value === 'string') return `string with ${value.length} characters`
  if (typeof value === 'object') return `object with ${Object.keys(value).length} keys`
  return typeof value
}

function summarizeValueForExecutionData(value: unknown, maxBytes: number): unknown {
  const size = getJsonByteSize(value, maxBytes)
  if (size === undefined || size <= maxBytes) {
    return value
  }

  return {
    _truncated: true,
    reason: 'execution_data_size_limit',
    originalBytes: size,
    summary: describeValue(value),
  }
}

function retainBoundedTraceContent<T>(value: T, maxBytes = MAX_TRACE_IO_BYTES): T | undefined {
  const size = getJsonByteSize(value, maxBytes)
  return size !== undefined && size <= maxBytes ? value : undefined
}

function compactModelToolCalls(
  calls: NonNullable<TraceSpan['modelToolCalls']>
): NonNullable<TraceSpan['modelToolCalls']> | undefined {
  const compacted = calls.map(({ arguments: callArguments, ...call }) => {
    const retainedArguments = retainBoundedTraceContent(callArguments)
    return {
      ...call,
      ...(retainedArguments !== undefined ? { arguments: retainedArguments } : {}),
    } as (typeof calls)[number]
  })
  return retainBoundedTraceContent(compacted)
}

function compactLegacyToolCalls(
  calls: NonNullable<TraceSpan['toolCalls']>
): NonNullable<TraceSpan['toolCalls']> | undefined {
  const compacted = calls.map(({ input, output, error, ...call }) => ({
    ...call,
    ...(retainBoundedTraceContent(input) !== undefined ? { input } : {}),
    ...(retainBoundedTraceContent(output) !== undefined ? { output } : {}),
    ...(retainBoundedTraceContent(error) !== undefined ? { error } : {}),
  }))
  return retainBoundedTraceContent(compacted)
}

function compactProviderTiming(
  providerTiming: NonNullable<TraceSpan['providerTiming']>
): NonNullable<TraceSpan['providerTiming']> {
  return {
    ...providerTiming,
    segments: providerTiming.segments.map(
      ({ assistantContent, thinkingContent, errorMessage, toolCalls, ...segment }) => ({
        ...segment,
        ...(retainBoundedTraceContent(assistantContent) !== undefined ? { assistantContent } : {}),
        ...(retainBoundedTraceContent(thinkingContent) !== undefined ? { thinkingContent } : {}),
        ...(retainBoundedTraceContent(errorMessage) !== undefined ? { errorMessage } : {}),
        ...(toolCalls
          ? {
              toolCalls: compactModelToolCalls(toolCalls) ?? stripModelToolCallArguments(toolCalls),
            }
          : {}),
      })
    ),
  }
}

function summarizeTraceSpansForExecutionData(traceSpans?: TraceSpan[]): TraceSpan[] | undefined {
  if (!traceSpans) {
    return traceSpans
  }

  return traceSpans.map((span) => {
    const {
      input,
      output,
      children,
      thinking,
      errorMessage,
      modelToolCalls,
      toolCalls,
      providerTiming,
      ...rest
    } = span
    const summarized: TraceSpan = { ...rest }

    const retainedInput = retainBoundedTraceContent(input)
    if (retainedInput !== undefined) summarized.input = retainedInput
    const retainedOutput = retainBoundedTraceContent(output)
    if (retainedOutput !== undefined) summarized.output = retainedOutput
    if (children?.length) {
      summarized.children = summarizeTraceSpansForExecutionData(children)
    }
    const retainedThinking = retainBoundedTraceContent(thinking)
    if (retainedThinking !== undefined) summarized.thinking = retainedThinking
    const retainedError = retainBoundedTraceContent(errorMessage)
    if (retainedError !== undefined) summarized.errorMessage = retainedError
    if (modelToolCalls) {
      summarized.modelToolCalls =
        compactModelToolCalls(modelToolCalls) ?? stripModelToolCallArguments(modelToolCalls)
    }
    if (toolCalls) {
      summarized.toolCalls =
        compactLegacyToolCalls(toolCalls) ?? stripLegacyToolCallContent(toolCalls)
    }
    if (providerTiming) summarized.providerTiming = compactProviderTiming(providerTiming)

    return summarized
  })
}

/** Puts each loop or parallel scope's own provenance back onto its masked copy. */
function restoreSubflowScopeProvenance(
  redactedScopes: Record<string, unknown> | undefined,
  originalScopes: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!redactedScopes) return redactedScopes
  const scopes = { ...redactedScopes }
  for (const [scopeId, originalScope] of Object.entries(originalScopes ?? {})) {
    const redactedScope = scopes[scopeId]
    if (!isRecordLike(redactedScope) || !isRecordLike(originalScope)) continue
    scopes[scopeId] = {
      ...redactedScope,
      ...filterUndefined({
        inputResolvedSecretTraceProvenance: originalScope.inputResolvedSecretTraceProvenance,
        resolvedSecretTraceProvenance: originalScope.resolvedSecretTraceProvenance,
      }),
    }
  }
  return scopes
}

function summarizeExecutionState(executionState?: SerializableExecutionState) {
  if (!executionState) {
    return undefined
  }

  return {
    executedBlockCount: executionState.executedBlocks.length,
    blockLogCount: executionState.blockLogs.length,
    completedLoopCount: executionState.completedLoops.length,
    activeExecutionPathLength: executionState.activeExecutionPath.length,
    pendingQueueLength: executionState.pendingQueue?.length ?? 0,
  }
}

function recordStoredByteSize(executionData: ExecutionData): {
  executionData: ExecutionData
  storedBytes?: number
} {
  const firstBytes = getJsonByteSize(executionData, EXECUTION_DATA_SIZE_PROBE_LIMIT)
  if (firstBytes === undefined) {
    return { executionData }
  }

  const withFirstSize = { ...executionData, executionDataStoredBytes: firstBytes }
  const secondBytes = getJsonByteSize(withFirstSize, EXECUTION_DATA_SIZE_PROBE_LIMIT)
  if (secondBytes === undefined || secondBytes === firstBytes) {
    return { executionData: withFirstSize, storedBytes: secondBytes ?? firstBytes }
  }

  const withSecondSize = { ...executionData, executionDataStoredBytes: secondBytes }
  return {
    executionData: withSecondSize,
    storedBytes: getJsonByteSize(withSecondSize, EXECUTION_DATA_SIZE_PROBE_LIMIT) ?? secondBytes,
  }
}

async function setExecutionLogWriteTimeouts(trx: Pick<typeof db, 'execute'>): Promise<void> {
  await trx.execute(
    sql.raw(`SET LOCAL statement_timeout = '${EXECUTION_LOG_STATEMENT_TIMEOUT_MS}ms'`)
  )
  await trx.execute(sql.raw(`SET LOCAL lock_timeout = '${EXECUTION_LOG_LOCK_TIMEOUT_MS}ms'`))
  await trx.execute(
    sql.raw(`SET LOCAL idle_in_transaction_session_timeout = '${EXECUTION_LOG_IDLE_TIMEOUT_MS}ms'`)
  )
}

/**
 * Throws {@link ExecutionScopeDeletedError} when the run's workspace no longer exists. Deleting a
 * workspace cascades its log rows away, so a missing log under a missing workspace is a run whose
 * owner deleted it, not a lost row.
 */
async function assertExecutionWorkspaceExists(
  client: Pick<typeof db, 'select'>,
  executionId: string,
  workspaceId: string | null | undefined
): Promise<void> {
  if (!workspaceId) return
  if (!(await workspaceRowExists(client, workspaceId))) {
    throw new ExecutionScopeDeletedError(executionId, 'workspace')
  }
}

async function workspaceRowExists(
  client: Pick<typeof db, 'select'>,
  workspaceId: string
): Promise<boolean> {
  const [row] = await client
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  return row !== undefined
}

/**
 * Whether a missing workflow is explained by its whole workspace having been deleted, which the
 * completion then reports as a deleted run. A failed lookup reports `false`, keeping the error.
 */
async function isWorkspaceDeleted(workspaceId: string | null | undefined): Promise<boolean> {
  if (!workspaceId) return false
  try {
    return !(await workspaceRowExists(execDb, workspaceId))
  } catch {
    return false
  }
}

function countTraceSpans(traceSpans?: TraceSpan[]): number {
  if (!Array.isArray(traceSpans) || traceSpans.length === 0) {
    return 0
  }

  return traceSpans.reduce((count, span) => count + 1 + countTraceSpans(span.children), 0)
}

/** The fields a traversed value carries when it is recognized as a file reference. */
interface TraversedFile {
  id: unknown
  name: unknown
  size: unknown
  type: unknown
  url: unknown
  key: unknown
  version?: unknown
}

/**
 * One recorded file entry in the log's `files` column. `version` rides along only for a workspace
 * file read with it, so an execution-scoped file simply carries none.
 */
function recordedFile(file: TraversedFile) {
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    type: file.type,
    url: file.url,
    key: file.key,
    ...(typeof file.version === 'number' ? { version: file.version } : {}),
  }
}

export class ExecutionLogger {
  private compactExecutionDataForStorage(
    executionData: ExecutionData,
    executionId: string,
    originalBytes = getJsonByteSize(executionData, EXECUTION_DATA_SIZE_PROBE_LIMIT)
  ): ExecutionData {
    if (originalBytes === undefined || originalBytes <= MAX_EXECUTION_DATA_BYTES) {
      return executionData
    }

    const { executionState: _executionState, ...executionDataWithoutState } = executionData
    const summarized: ExecutionData = {
      ...executionDataWithoutState,
      traceSpans: summarizeTraceSpansForExecutionData(executionData.traceSpans),
      finalOutput: summarizeValueForExecutionData(
        executionData.finalOutput,
        MAX_WORKFLOW_VALUE_BYTES
      ) as BlockOutputData,
      executionDataTruncated: true,
      executionDataOriginalBytes: originalBytes,
      executionDataMaxBytes: MAX_EXECUTION_DATA_BYTES,
      executionDataTruncationReason:
        'Execution log exceeded the maximum stored payload size, so large inputs and outputs were summarized.',
    }

    if (executionData.workflowInput !== undefined) {
      summarized.workflowInput = summarizeValueForExecutionData(
        executionData.workflowInput,
        MAX_WORKFLOW_VALUE_BYTES
      )
    }

    if (executionData.executionState) {
      summarized.executionStateSummary = summarizeExecutionState(executionData.executionState)
    }

    const summarizedWithSize = recordStoredByteSize(summarized)
    if (
      summarizedWithSize.storedBytes !== undefined &&
      summarizedWithSize.storedBytes <= MAX_EXECUTION_DATA_BYTES
    ) {
      logger.warn('Summarized oversized workflow execution data before storing log', {
        executionId,
        originalBytes,
        storedBytes: summarizedWithSize.storedBytes,
        maxBytes: MAX_EXECUTION_DATA_BYTES,
      })
      return summarizedWithSize.executionData
    }

    const minimal: ExecutionData = {
      secretProjectionVersion: SECRET_PROJECTION_VERSION,
      ...(executionData.resolvedSecretTraceProvenance !== undefined
        ? { resolvedSecretTraceProvenance: executionData.resolvedSecretTraceProvenance }
        : {}),
      ...(executionData.environment ? { environment: executionData.environment } : {}),
      ...(executionData.trigger ? { trigger: executionData.trigger } : {}),
      ...(executionData.billingAttribution
        ? { billingAttribution: executionData.billingAttribution }
        : {}),
      ...(executionData.correlation ? { correlation: executionData.correlation } : {}),
      ...(executionData.error ? { error: executionData.error } : {}),
      ...(executionData.lastStartedBlock
        ? { lastStartedBlock: executionData.lastStartedBlock }
        : {}),
      ...(executionData.lastCompletedBlock
        ? { lastCompletedBlock: executionData.lastCompletedBlock }
        : {}),
      ...(executionData.completionFailure
        ? { completionFailure: executionData.completionFailure }
        : {}),
      ...(executionData.finalizationPath
        ? { finalizationPath: executionData.finalizationPath }
        : {}),
      hasTraceSpans: executionData.hasTraceSpans,
      traceSpanCount: executionData.traceSpanCount,
      hasHandledErrors: executionData.hasHandledErrors,
      traceSpans: summarizeTraceSpansWithoutIo(executionData.traceSpans),
      finalOutput: summarizeValueForExecutionData(executionData.finalOutput, MAX_TRACE_IO_BYTES) as
        BlockOutputData | undefined,
      tokens: executionData.tokens,
      models: executionData.models,
      executionStateSummary: summarizeExecutionState(executionData.executionState),
      executionDataTruncated: true,
      executionDataOriginalBytes: originalBytes,
      executionDataMaxBytes: MAX_EXECUTION_DATA_BYTES,
      executionDataTruncationReason:
        'Execution log exceeded the maximum stored payload size after summarization, so trace payload details were omitted.',
    }

    const minimalWithSize = recordStoredByteSize(minimal)

    if (
      minimalWithSize.storedBytes !== undefined &&
      minimalWithSize.storedBytes > MAX_EXECUTION_DATA_BYTES
    ) {
      const metadataOnly: ExecutionData = {
        secretProjectionVersion: SECRET_PROJECTION_VERSION,
        ...(executionData.billingAttribution
          ? { billingAttribution: executionData.billingAttribution }
          : {}),
        ...(executionData.correlation ? { correlation: executionData.correlation } : {}),
        hasTraceSpans: executionData.hasTraceSpans,
        traceSpanCount: executionData.traceSpanCount,
        hasHandledErrors: executionData.hasHandledErrors,
        tokens: executionData.tokens,
        models: executionData.models,
        executionDataTruncated: true,
        executionDataOriginalBytes: originalBytes,
        executionDataMaxBytes: MAX_EXECUTION_DATA_BYTES,
        executionDataTruncationReason:
          'Execution log exceeded the maximum stored payload size after minimal summarization, so only execution metadata was stored.',
      }

      const metadataOnlyWithSize = recordStoredByteSize(metadataOnly)
      logger.warn(
        'Stored metadata-only workflow execution data after oversized log summarization',
        {
          executionId,
          originalBytes,
          storedBytes: metadataOnlyWithSize.storedBytes,
          minimalBytes: minimalWithSize.storedBytes,
          summarizedBytes: summarizedWithSize.storedBytes,
          maxBytes: MAX_EXECUTION_DATA_BYTES,
        }
      )

      return metadataOnlyWithSize.executionData
    }

    logger.warn('Stored minimal workflow execution data after oversized log summarization', {
      executionId,
      originalBytes,
      storedBytes: minimalWithSize.storedBytes,
      summarizedBytes: summarizedWithSize.storedBytes,
      maxBytes: MAX_EXECUTION_DATA_BYTES,
    })

    return minimalWithSize.executionData
  }

  /**
   * Assemble the final `execution_data` for the terminal UPDATE. Live progress
   * markers are sourced from `progressMarkers` (Redis, current run) and fall back
   * to markers already on the row — the legacy SQL path and resumed rows that
   * folded markers in at their prior pause boundary.
   */
  private buildCompletedExecutionData(params: {
    existingExecutionData?: WorkflowExecutionLog['executionData']
    billingAttribution?: BillingAttributionSnapshot
    progressMarkers?: ExecutionProgressMarkers
    traceSpans?: TraceSpan[]
    finalOutput: BlockOutputData
    finalizationPath?: ExecutionFinalizationPath
    completionFailure?: string
    executionCost: {
      tokens: {
        input: number
        output: number
        total: number
      }
      models: NonNullable<WorkflowExecutionLog['executionData']['models']>
    }
    executionState?: SerializableExecutionState
    workflowInput?: unknown
  }): WorkflowExecutionLog['executionData'] {
    const {
      existingExecutionData,
      billingAttribution: providedBillingAttribution,
      progressMarkers,
      traceSpans,
      finalOutput,
      finalizationPath,
      completionFailure,
      executionCost,
      executionState,
      workflowInput,
    } = params
    const billingAttribution =
      providedBillingAttribution ?? existingExecutionData?.billingAttribution
    const traceSpanCount = countTraceSpans(traceSpans)

    const lastStartedBlock = pickLatestStartedMarker(
      progressMarkers?.lastStartedBlock,
      existingExecutionData?.lastStartedBlock
    )
    const lastCompletedBlock = pickLatestCompletedMarker(
      progressMarkers?.lastCompletedBlock,
      existingExecutionData?.lastCompletedBlock
    )

    return {
      secretProjectionVersion: SECRET_PROJECTION_VERSION,
      ...(existingExecutionData?.environment
        ? { environment: existingExecutionData.environment }
        : {}),
      ...(existingExecutionData?.trigger ? { trigger: existingExecutionData.trigger } : {}),
      ...(billingAttribution ? { billingAttribution } : {}),
      ...(existingExecutionData?.correlation || existingExecutionData?.trigger?.data?.correlation
        ? {
            correlation:
              existingExecutionData?.correlation ||
              existingExecutionData?.trigger?.data?.correlation,
          }
        : {}),
      ...(existingExecutionData?.error ? { error: existingExecutionData.error } : {}),
      ...(lastStartedBlock ? { lastStartedBlock } : {}),
      ...(lastCompletedBlock ? { lastCompletedBlock } : {}),
      ...(completionFailure ? { completionFailure } : {}),
      ...(finalizationPath ? { finalizationPath } : {}),
      hasTraceSpans: traceSpanCount > 0,
      traceSpanCount,
      hasHandledErrors: traceSpansHaveHandledErrors(traceSpans),
      traceSpans,
      finalOutput,
      tokens: {
        input: executionCost.tokens.input,
        output: executionCost.tokens.output,
        total: executionCost.tokens.total,
      },
      models: executionCost.models,
      ...(executionState ? { executionState } : {}),
      ...(workflowInput !== undefined ? { workflowInput } : {}),
    }
  }

  /**
   * Creates the execution's `running` log row, pointing it at the (deduplicated)
   * workflow-state snapshot. Idempotent per execution id: when the row already
   * exists — a retried job or a resumed start — only its deadline is refreshed.
   */
  async startWorkflowExecution(params: {
    workflowId: string
    workspaceId: string
    executionId: string
    trigger: ExecutionTrigger
    environment: ExecutionEnvironment
    actorUserId?: string | null
    billingAttribution?: BillingAttributionSnapshot
    workflowState: WorkflowState
    deploymentVersionId?: string
    executionDeadlineAt?: Date
  }): Promise<void> {
    const {
      workflowId,
      workspaceId,
      executionId,
      trigger,
      environment,
      billingAttribution,
      workflowState,
      deploymentVersionId,
      executionDeadlineAt,
    } = params
    const execLog = logger.withMetadata({ workflowId, workspaceId, executionId })

    execLog.debug('Starting workflow execution')

    const insertRunningLog = async (stateSnapshotId: string) => {
      const [inserted] = await execDb
        .insert(workflowExecutionLogs)
        .values({
          id: generateId(),
          workflowId,
          workspaceId,
          executionId,
          stateSnapshotId,
          deploymentVersionId: deploymentVersionId ?? null,
          level: 'info',
          status: 'running',
          trigger: trigger.type,
          startedAt: new Date(),
          endedAt: null,
          totalDurationMs: null,
          executionDeadlineAt: executionDeadlineAt ?? null,
          executionData: {
            secretProjectionVersion: SECRET_PROJECTION_VERSION,
            environment,
            trigger,
            ...(billingAttribution ? { billingAttribution } : {}),
            ...(trigger.data?.correlation ? { correlation: trigger.data.correlation } : {}),
            hasTraceSpans: false,
            traceSpanCount: 0,
          },
        })
        .onConflictDoNothing({ target: workflowExecutionLogs.executionId })
        .returning({ id: workflowExecutionLogs.id })
      return inserted
    }

    let snapshot = await snapshotService.resolveSnapshot(workflowId, workflowState)
    let inserted: { id: string } | undefined
    try {
      inserted = await insertRunningLog(snapshot.id)
    } catch (error) {
      if (
        getPostgresErrorCode(error) !== FOREIGN_KEY_VIOLATION ||
        getPostgresConstraintName(error) !== STATE_SNAPSHOT_FOREIGN_KEY
      ) {
        throw error
      }
      /**
       * A snapshot resolved before the insert can be deleted underneath it by
       * orphan cleanup when no log references it yet. Resolve it again from the
       * database, which recreates the row if it is gone.
       */
      snapshot = await snapshotService.resolveSnapshot(workflowId, workflowState, { fresh: true })
      inserted = await insertRunningLog(snapshot.id)
    }

    if (inserted) {
      snapshotService.rememberReferencedSnapshot(snapshot)
      execLog.debug('Created workflow log', { logId: inserted.id })
      return
    }

    execLog.debug('Execution log already exists, skipping duplicate INSERT (idempotent)')
    await execDb
      .update(workflowExecutionLogs)
      .set({ executionDeadlineAt: executionDeadlineAt ?? null })
      .where(
        and(
          eq(workflowExecutionLogs.executionId, executionId),
          sql`${workflowExecutionLogs.status} IN ('pending', 'running')`
        )
      )
  }

  /**
   * Mask PII from log content before persistence when the execution's workspace
   * (via workspace override or org default) has enterprise PII redaction enabled.
   * Resolved at persist time so both the inline and externalized write paths are
   * covered. Returns the payload unchanged when disabled or non-enterprise.
   */
  private async applyPiiRedaction(
    workspaceId: string | null,
    payload: RedactablePayload,
    storeContext: { workflowId?: string | null; executionId: string; userId?: string | null },
    maskMemo: PiiMaskMemo | undefined,
    onRedactionStart?: () => Promise<void>
  ): Promise<RedactablePayload> {
    if (!workspaceId) return payload

    const [row] = await db
      .select({ orgSettings: organization.dataRetentionSettings })
      .from(workspace)
      .leftJoin(organization, eq(organization.id, workspace.organizationId))
      .where(eq(workspace.id, workspaceId))
      .limit(1)
    if (!row) return payload

    // Stored rules are the source of truth. Absence of rules yields the disabled
    // default, so non-PII organizations incur only the lookup.
    const config = resolveEffectivePiiRedaction({ orgSettings: row.orgSettings, workspaceId }).logs
    if (!config.enabled) return payload

    // Masking large payloads can take a while; let the caller surface the phase
    // (e.g. flip the log row to 'redacting') before the slow work starts.
    await onRedactionStart?.()

    // The string redactor can't reach values already offloaded to large-value
    // storage (>8MB refs). Always hydrate → mask → re-store them under the LOGS
    // policy, even if the block-output stage already masked before offload: that
    // used the block-output entity set, which can differ from the logs set, so
    // the log's large values must get the logs policy applied like inline content
    // does. Masking is idempotent, so already-masked spans are unaffected; a ref
    // that can't be materialized/re-stored falls back to a marker.
    // A completed run hands over live execution state rather than a JSON clone;
    // normalize it (Dates to strings, undefined dropped) so masking sees the
    // same shapes the persisted state will have. Other states are JSON already.
    const normalizedPayload = !isLiveExecutionState(payload.executionState)
      ? payload
      : {
          ...payload,
          // utils-lint-allow: JSON normalization of the state, not a deep clone
          executionState: JSON.parse(JSON.stringify(payload.executionState)),
        }
    const working = await redactLargeValueRefs(normalizedPayload, {
      entityTypes: config.entityTypes,
      language: config.language,
      customPatterns: config.customPatterns,
      store: {
        workspaceId,
        workflowId: storeContext.workflowId ?? undefined,
        executionId: storeContext.executionId,
        userId: storeContext.userId ?? undefined,
      },
    })

    return redactPIIFromExecution(working, {
      entityTypes: config.entityTypes,
      language: config.language,
      customPatterns: config.customPatterns,
      maskMemo,
    })
  }

  /**
   * Restores server-only lifecycle metadata after broad execution-state PII masking. The masker
   * walks every string leaf, so it can rewrite a substring of an encrypted provenance entry or an
   * id and make it unusable; these fields carry no user content, so the originals go back verbatim.
   */
  private preservePrivateExecutionStateMetadata(
    redactedState: SerializableExecutionState | undefined,
    originalState: SerializableExecutionState | undefined
  ): SerializableExecutionState | undefined {
    if (!redactedState || !originalState) return redactedState

    const blockStates = { ...redactedState.blockStates }
    for (const [blockId, originalBlockState] of Object.entries(originalState.blockStates)) {
      const redactedBlockState = blockStates[blockId]
      if (redactedBlockState && originalBlockState.resolvedSecretTraceProvenance) {
        blockStates[blockId] = {
          ...redactedBlockState,
          resolvedSecretTraceProvenance: originalBlockState.resolvedSecretTraceProvenance,
        }
      }
    }
    const blockLogs = redactedState.blockLogs.map((log, index) => {
      const displayProvenance = originalState.blockLogs[index]?.displayResolvedSecretTraceProvenance
      return displayProvenance
        ? { ...log, displayResolvedSecretTraceProvenance: displayProvenance }
        : log
    })

    return {
      ...redactedState,
      blockStates,
      blockLogs,
      ...filterUndefined({
        loopExecutions: restoreSubflowScopeProvenance(
          redactedState.loopExecutions,
          originalState.loopExecutions
        ),
        parallelExecutions: restoreSubflowScopeProvenance(
          redactedState.parallelExecutions,
          originalState.parallelExecutions
        ),
        sourceExecutionId: originalState.sourceExecutionId,
        trustedLargeValueAccess: originalState.trustedLargeValueAccess,
        resolvedSecretTraceProvenance: originalState.resolvedSecretTraceProvenance,
        workflowVariableResolvedSecretTraceProvenance:
          originalState.workflowVariableResolvedSecretTraceProvenance,
        workflowInputResolvedSecretTraceProvenance:
          originalState.workflowInputResolvedSecretTraceProvenance,
        finalOutputResolvedSecretTraceProvenance:
          originalState.finalOutputResolvedSecretTraceProvenance,
        resolvedSecretTraceCheckpointVersion: originalState.resolvedSecretTraceCheckpointVersion,
      }),
    }
  }

  async loadTraceSpansForProjection(params: {
    executionId: string
    workflowId: string
    workspaceId: string | null
    traceSpans: TraceSpan[]
    isResume?: boolean
  }): Promise<TraceSpan[]> {
    let sourceSpans = params.traceSpans
    if (params.isResume && sourceSpans.length === 0) {
      const [existingLog] = await execDb
        .select({ executionData: workflowExecutionLogs.executionData })
        .from(workflowExecutionLogs)
        .where(eq(workflowExecutionLogs.executionId, params.executionId))
        .limit(1)
      const executionData = await materializeExecutionData(
        existingLog?.executionData as Record<string, unknown> | null,
        {
          workspaceId: params.workspaceId,
          workflowId: params.workflowId,
          executionId: params.executionId,
        }
      )
      if (Array.isArray(executionData.traceSpans)) {
        sourceSpans = executionData.traceSpans as TraceSpan[]
      }
    }

    return sourceSpans
  }

  async prepareTraceSpansForProjection(params: {
    workflowId: string
    executionId: string
    workspaceId: string | null
    userId?: string | null
    traceSpans: TraceSpan[]
    /** Shared with the same run's completion call (see {@link PiiMaskMemo}). */
    piiMaskMemo?: PiiMaskMemo
  }): Promise<TraceSpan[]> {
    const filtered = filterForDisplay(params.traceSpans)
    const redacted = redactApiKeys(filtered)
    const pii = await this.applyPiiRedaction(
      params.workspaceId,
      { traceSpans: redacted },
      {
        workflowId: params.workflowId,
        executionId: params.executionId,
        userId: params.userId ?? undefined,
      },
      params.piiMaskMemo
    )
    return pii.traceSpans as TraceSpan[]
  }

  /**
   * Which of a run's scopes no longer exists, read by primary key: the workspace first, since
   * deleting it also deletes the workflow. `null` when both still exist.
   */
  async findDeletedExecutionScope(params: {
    workspaceId: string
    workflowId: string
  }): Promise<ExecutionScope | null> {
    if (!(await workspaceRowExists(execDb, params.workspaceId))) return 'workspace'
    const [workflowRow] = await execDb
      .select({ id: workflow.id })
      .from(workflow)
      .where(eq(workflow.id, params.workflowId))
      .limit(1)
    return workflowRow ? null : 'workflow'
  }

  /**
   * Writes the run's terminal log state. Throws {@link ExecutionScopeDeletedError} when the log
   * row is gone because `workspaceId` was deleted, before any redaction, storage, or billing work.
   */
  async completeWorkflowExecution(params: {
    executionId: string
    /** The run's workspace, checked only when its log row is missing. */
    workspaceId?: string
    endedAt: string
    totalDurationMs: number
    costSummary: {
      totalCost: number
      totalInputCost: number
      totalOutputCost: number
      totalTokens: number
      totalPromptTokens: number
      totalCompletionTokens: number
      baseExecutionCharge: number
      models: Record<
        string,
        {
          input: number
          output: number
          total: number
          toolCost?: number
          tokens: { input: number; output: number; total: number }
        }
      >
      charges?: Record<string, { total: number }>
    }
    finalOutput: BlockOutputData
    traceSpans?: TraceSpan[]
    workflowInput?: any
    executionState?: SerializableExecutionState
    finalizationPath?: ExecutionFinalizationPath
    completionFailure?: string
    isResume?: boolean
    level?: 'info' | 'error'
    status?: 'completed' | 'failed' | 'cancelled' | 'pending'
    actorUserId?: string | null
    billingAttribution?: BillingAttributionSnapshot
    /** Shared with the same run's trace-span call (see {@link PiiMaskMemo}). */
    piiMaskMemo?: PiiMaskMemo
  }): Promise<CompletedWorkflowExecutionLog> {
    const {
      executionId,
      endedAt,
      totalDurationMs,
      costSummary,
      finalOutput,
      traceSpans,
      workflowInput,
      executionState,
      finalizationPath,
      completionFailure,
      isResume,
      level: levelOverride,
      status: statusOverride,
      actorUserId: providedActorUserId,
      billingAttribution: providedBillingAttribution,
    } = params

    let execLog = logger.withMetadata({ executionId })
    execLog.debug('Completing workflow execution', { isResume })

    const [existingLog] = await execDb
      .select()
      .from(workflowExecutionLogs)
      .where(eq(workflowExecutionLogs.executionId, executionId))
      .limit(1)
    if (existingLog) {
      execLog = execLog.withMetadata({
        workflowId: existingLog.workflowId ?? undefined,
        workspaceId: existingLog.workspaceId ?? undefined,
      })
    } else {
      await assertExecutionWorkspaceExists(execDb, executionId, params.workspaceId)
    }
    const existingExecutionData = existingLog?.executionData as
      WorkflowExecutionLog['executionData'] | undefined
    const billingAttribution =
      providedBillingAttribution ?? existingExecutionData?.billingAttribution
    const actorUserId =
      billingAttribution?.actorUserId ??
      providedActorUserId ??
      this.extractActorUserId(existingLog?.executionData)

    // Determine if workflow failed by checking trace spans for unhandled errors.
    // Errors handled by error handler paths (errorHandled: true) don't count as
    // workflow failures. Use the override if provided (cost-only fallback).
    const hasErrors = traceSpansIndicateFailure(traceSpans)

    const level = levelOverride ?? (hasErrors ? 'error' : 'info')
    const status = statusOverride ?? (hasErrors ? 'failed' : 'completed')

    // For resume executions, rebuild trace spans from the aggregated logs
    const mergedTraceSpans = traceSpans

    const executionCost = {
      total: costSummary.totalCost,
      input: costSummary.totalInputCost,
      output: costSummary.totalOutputCost,
      tokens: {
        input: costSummary.totalPromptTokens,
        output: costSummary.totalCompletionTokens,
        total: costSummary.totalTokens,
      },
      models: costSummary.models,
    }

    const progressMarkers = await getProgressMarkers(executionId)

    const builtExecutionData = this.buildCompletedExecutionData({
      existingExecutionData,
      billingAttribution,
      progressMarkers: progressMarkers ?? undefined,
      traceSpans: mergedTraceSpans,
      finalOutput,
      finalizationPath,
      completionFailure,
      executionCost,
      executionState,
      workflowInput,
    })

    // Extract files from the full (pre-summarization) payload so large runs keep
    // every file reference even when the inline fallback later summarizes spans.
    const executionFiles = this.extractFilesFromExecution(
      builtExecutionData.traceSpans,
      builtExecutionData.finalOutput,
      builtExecutionData.workflowInput
    )

    const preparedTraceSpans = builtExecutionData.traceSpans
    const filteredFinalOutput = filterForDisplay(builtExecutionData.finalOutput)
    const filteredWorkflowInput =
      builtExecutionData.workflowInput !== undefined
        ? filterForDisplay(builtExecutionData.workflowInput)
        : undefined
    const redactedFinalOutput = redactApiKeys(filteredFinalOutput)
    const redactedWorkflowInput =
      filteredWorkflowInput !== undefined ? redactApiKeys(filteredWorkflowInput) : undefined

    const pii = await this.applyPiiRedaction(
      existingLog?.workspaceId ?? null,
      {
        traceSpans: [],
        finalOutput: redactedFinalOutput,
        ...(redactedWorkflowInput !== undefined ? { workflowInput: redactedWorkflowInput } : {}),
        ...(builtExecutionData.error !== undefined ? { error: builtExecutionData.error } : {}),
        ...(builtExecutionData.completionFailure !== undefined
          ? { completionFailure: builtExecutionData.completionFailure }
          : {}),
        ...(builtExecutionData.trigger !== undefined
          ? { trigger: builtExecutionData.trigger }
          : {}),
        ...(builtExecutionData.executionState !== undefined
          ? { executionState: builtExecutionData.executionState }
          : {}),
        ...(builtExecutionData.environment !== undefined
          ? { environment: builtExecutionData.environment }
          : {}),
        ...(builtExecutionData.correlation !== undefined
          ? { correlation: builtExecutionData.correlation }
          : {}),
      },
      {
        workflowId: existingLog?.workflowId ?? null,
        executionId,
        userId: actorUserId,
      },
      params.piiMaskMemo,
      async () => {
        // Execution is done but the log payload is still being masked — surface
        // that as 'redacting' so the Logs UI doesn't show a stale 'running'.
        // Guarded on 'running' so a concurrent cancellation is never clobbered;
        // the terminal update below overwrites with the final status either way.
        // Purely cosmetic: a failed write must never abort masking/finalization.
        try {
          await db
            .update(workflowExecutionLogs)
            .set({ status: 'redacting' })
            .where(
              and(
                eq(workflowExecutionLogs.executionId, executionId),
                eq(workflowExecutionLogs.status, 'running')
              )
            )
        } catch (error) {
          logger.warn('Failed to set redacting status on execution log', {
            executionId,
            error: getErrorMessage(error),
          })
        }
      }
    )

    const rawDurationMs =
      isResume && existingLog?.startedAt
        ? new Date(endedAt).getTime() - new Date(existingLog.startedAt).getTime()
        : totalDurationMs
    const totalDuration =
      typeof rawDurationMs === 'number' && Number.isFinite(rawDurationMs)
        ? Math.max(0, Math.round(rawDurationMs))
        : 0

    const safeExecutionState = this.preservePrivateExecutionStateMetadata(
      pii.executionState as SerializableExecutionState | undefined,
      builtExecutionData.executionState
    )

    /**
     * Duplicated top-level so the display projection can still rebuild its
     * registry after compaction drops `executionState`. Read from the
     * pre-redaction state: `preservePrivateExecutionStateMetadata` copies the
     * provenance across verbatim, and this one also survives redaction
     * producing no state at all.
     */
    const runProvenance = builtExecutionData.executionState?.resolvedSecretTraceProvenance

    const cleanExecutionData: ExecutionData = {
      ...builtExecutionData,
      ...(runProvenance !== undefined ? { resolvedSecretTraceProvenance: runProvenance } : {}),
      traceSpans: copyTraceSpansWithoutCosts(preparedTraceSpans),
      finalOutput: pii.finalOutput as BlockOutputData,
      ...(pii.workflowInput !== undefined ? { workflowInput: pii.workflowInput } : {}),
      ...(pii.error !== undefined ? { error: pii.error as string } : {}),
      ...(pii.completionFailure !== undefined
        ? { completionFailure: pii.completionFailure as string }
        : {}),
      ...(pii.trigger !== undefined ? { trigger: pii.trigger as ExecutionTrigger } : {}),
      ...(safeExecutionState !== undefined ? { executionState: safeExecutionState } : {}),
      ...(pii.environment !== undefined
        ? { environment: pii.environment as ExecutionEnvironment }
        : {}),
      ...(pii.correlation !== undefined && builtExecutionData.correlation
        ? {
            correlation: {
              ...(pii.correlation as NonNullable<ExecutionData['correlation']>),
              // Server-issued, and matched exactly by readers that authorize on them.
              source: builtExecutionData.correlation.source,
              executionId: builtExecutionData.correlation.executionId,
            },
          }
        : {}),
    }

    // Bounded in-memory form. Returned to callers (notification delivery/events)
    // and reused as the inline-storage fallback below. This is a no-op for
    // payloads already within MAX_EXECUTION_DATA_BYTES.
    const executionDataBytes = getJsonByteSize(cleanExecutionData, EXECUTION_DATA_SIZE_PROBE_LIMIT)
    const completedExecutionData = this.compactExecutionDataForStorage(
      cleanExecutionData,
      executionId,
      executionDataBytes
    )

    /**
     * Persists the full payload to object storage first. Blob storage supports
     * up to MAX_DURABLE_LARGE_VALUE_BYTES (64MB), preserving full-fidelity trace
     * IO beyond the inline row budget. Externalization requires the execution
     * actor because workspace_files.user_id is non-null.
     */
    let storedExecutionData = cleanExecutionData as Record<string, unknown>
    if (isExecutionMemoryHigh()) {
      execLog.warn('Skipping execution-data externalization: process memory is high', {
        executionId,
      })
    } else if (actorUserId) {
      storedExecutionData = await externalizeExecutionData(
        storedExecutionData,
        {
          workspaceId: existingLog?.workspaceId ?? null,
          workflowId: existingLog?.workflowId ?? null,
          executionId,
          userId: actorUserId,
        },
        {
          measuredBytes:
            executionDataBytes !== undefined && executionDataBytes <= MAX_EXECUTION_DATA_BYTES
              ? executionDataBytes
              : undefined,
        }
      )
    } else {
      execLog.warn('Skipping execution-data externalization: missing owner userId', {
        executionId,
      })
    }

    // A successful externalization returns a slim row carrying TRACE_STORE_REF_KEY.
    // Only when externalization was skipped or fell back to inline do we compact
    // the payload to keep the Postgres row within MAX_EXECUTION_DATA_BYTES.
    if (!(TRACE_STORE_REF_KEY in storedExecutionData)) {
      storedExecutionData = completedExecutionData as Record<string, unknown>
    } else if (billingAttribution) {
      storedExecutionData.billingAttribution = billingAttribution
    }
    const completedExecutionLargeValueKeys = collectLargeValueReferenceKeys(storedExecutionData)

    const exactBillingContext = billingAttribution
      ? toBillingContext(billingAttribution)
      : undefined

    /**
     * The usage ledger is written before the terminal status commits, so a reader that
     * sees a finished run also sees its itemized cost: `buildCostLedger` reads a run with
     * no ledger rows as one that has no ledger at all. Skipped without a log row, whose
     * completion below throws before this boundary could bill anything.
     */
    let usageRecording = NO_USAGE_RECORDED
    let emailContext: UsageThresholdEmailContext | undefined
    if (existingLog) {
      try {
        // Skip workflow lookup if workflow was deleted.
        const wf = existingLog.workflowId
          ? (await db.select().from(workflow).where(eq(workflow.id, existingLog.workflowId)))[0]
          : undefined

        const payerContactUserId = billingAttribution?.billedAccountUserId ?? actorUserId
        const usr =
          wf && payerContactUserId
            ? (
                await db
                  .select({ id: userTable.id, email: userTable.email, name: userTable.name })
                  .from(userTable)
                  .where(eq(userTable.id, payerContactUserId))
                  .limit(1)
              )[0]
            : undefined

        /**
         * The pre-increment usage for the threshold email is read BEFORE recording. The
         * organization read is the soft one: the email is level-triggered and claimed
         * once per period, so a lagging sum only delays it.
         */
        if (
          billingAttribution?.billingEntity.type === 'organization' &&
          billingAttribution.payerSubscription &&
          exactBillingContext
        ) {
          const organizationId = billingAttribution.billingEntity.id
          const payerSubscription = billingAttribution.payerSubscription
          const [{ getDisplayPlanName }, { limit: orgLimit }, orgUsageBefore] = await Promise.all([
            import('@/lib/billing/plan-helpers'),
            getOrgUsageLimit(organizationId, {
              id: payerSubscription.id,
              plan: payerSubscription.plan,
              seats: payerSubscription.seats,
              billingInterval: payerSubscription.billingInterval,
            }),
            readSoftGateUsageCost(
              billingAttribution.billingEntity,
              exactBillingContext.billingPeriod
            ),
          ])
          emailContext = {
            scope: 'organization',
            organizationId,
            planName: getDisplayPlanName(payerSubscription.plan),
            periodStart: exactBillingContext.billingPeriod.start,
            orgLimit,
            orgUsageBefore,
          }
        } else if (
          billingAttribution?.billingEntity.type === 'user' &&
          exactBillingContext &&
          usr?.email
        ) {
          const sub = await getHighestPriorityPersonalSubscription(usr.id)
          const { getDisplayPlanName } = await import('@/lib/billing/plan-helpers')
          emailContext = {
            scope: 'user',
            userId: usr.id,
            userEmail: usr.email,
            userName: usr.name,
            planName: getDisplayPlanName(sub?.plan),
            periodStart: exactBillingContext.billingPeriod.start,
            before: await checkResolvedUsageStatus(usr.id, sub, exactBillingContext),
            trialEnd: isTrialingSubscription(sub) ? (sub?.trialEnd ?? null) : null,
          }
        }
      } catch (e) {
        execLog.warn('Usage threshold notification check failed (non-fatal)', { error: e })
      }

      // Record usage exactly once for every path; a failed threshold read above must
      // never leave the run unbilled. The recorded increment is the amount billed at
      // this boundary, not the cumulative run total — so resumed runs don't
      // double-count pre-pause cost in the threshold email.
      usageRecording = await this.recordExecutionUsage(
        existingLog.workflowId,
        costSummary,
        existingLog.trigger as ExecutionTrigger['type'],
        executionId,
        actorUserId,
        exactBillingContext,
        status !== 'pending',
        existingLog.workspaceId
      )
      // Once the run's spend is in the ledger, the hold it ran under is no longer needed. A failed
      // write keeps the hold until it expires, so other runs still count the unrecorded spend.
      if (
        usageRecording.ledgerCurrent &&
        isHosted &&
        isBillingEnabled &&
        billingAttribution &&
        runCapEnforcement(billingAttribution) === 'strict'
      ) {
        await releaseSpendHold(billingAttribution.billingEntity, executionId).catch((error) =>
          execLog.warn('Spend hold release failed; it expires on its own', {
            error: getErrorMessage(error),
          })
        )
      }
    }

    const { updatedLog, completionPersisted } = await execDb.transaction(async (tx) => {
      await setExecutionLogWriteTimeouts(tx)

      const [log] = await tx
        .update(workflowExecutionLogs)
        .set({
          level,
          status,
          endedAt: new Date(endedAt),
          totalDurationMs: totalDuration,
          executionDeadlineAt: null,
          files: executionFiles.length > 0 ? executionFiles : null,
          executionData: storedExecutionData,
          // Faithful projection of the usage_log ledger. Neither cost_total nor
          // models_used may regress below a prior boundary: a paused run that
          // resumes into an empty-span error/cancel/cost-only fallback produces a
          // base-only summary. GREATEST keeps the higher cumulative cost_total,
          // and models_used is overwritten only when this boundary actually has
          // models — so both stay == SUM(usage_log) on every monotonic path. When
          // this boundary's ledger write already set the exact reconciled sum, that
          // value stands.
          ...(usageRecording.costTotalRefined
            ? {}
            : {
                costTotal: sql`GREATEST(COALESCE(${workflowExecutionLogs.costTotal}, 0), ${costSummary.totalCost.toString()}::numeric)`,
              }),
          ...(Object.keys(costSummary.models).length > 0
            ? { modelsUsed: Object.keys(costSummary.models) }
            : {}),
        })
        .where(
          and(
            eq(workflowExecutionLogs.executionId, executionId),
            status === 'cancelled'
              ? inArray(workflowExecutionLogs.status, [
                  'running',
                  'pending',
                  'paused',
                  'redacting',
                  'cancelled',
                ])
              : sql`${workflowExecutionLogs.status} != 'cancelled'`
          )
        )
        .returning()

      if (!log) {
        const [currentLog] = await tx
          .select()
          .from(workflowExecutionLogs)
          .where(eq(workflowExecutionLogs.executionId, executionId))
          .limit(1)

        const competingTerminalStateWon =
          currentLog?.status === 'cancelled' ||
          (status === 'cancelled' &&
            (currentLog?.status === 'completed' || currentLog?.status === 'failed'))
        if (competingTerminalStateWon) {
          return { updatedLog: currentLog, completionPersisted: false }
        }
        if (!currentLog) {
          await assertExecutionWorkspaceExists(
            tx,
            executionId,
            existingLog?.workspaceId ?? params.workspaceId
          )
        }
        throw new Error(`Workflow log not found for execution ${executionId}`)
      }

      await replaceLargeValueReferenceKeysWithClient(
        tx,
        {
          workspaceId: log.workspaceId,
          workflowId: log.workflowId,
          executionId,
          source: 'execution_log',
        },
        completedExecutionLargeValueKeys
      )
      await markFinishedRunsDirty(tx, [log])

      return { updatedLog: log, completionPersisted: true }
    })

    if (progressMarkers !== null) void clearProgressMarkers(executionId)

    if (emailContext) {
      const costDelta = usageRecording.recordedIncrement
      try {
        if (emailContext.scope === 'user') {
          await maybeSendUsageThresholdEmail({
            scope: 'user',
            userId: emailContext.userId,
            userEmail: emailContext.userEmail,
            userName: emailContext.userName || undefined,
            planName: emailContext.planName,
            periodStart: emailContext.periodStart,
            workspaceId: updatedLog.workspaceId,
            usageBefore: emailContext.before.currentUsage,
            costDelta,
            limit: emailContext.before.limit,
            trialEnd: emailContext.trialEnd,
          })
        } else {
          await maybeSendUsageThresholdEmail({
            scope: 'organization',
            organizationId: emailContext.organizationId,
            planName: emailContext.planName,
            periodStart: emailContext.periodStart,
            workspaceId: updatedLog.workspaceId,
            usageBefore: emailContext.orgUsageBefore,
            costDelta,
            limit: emailContext.orgLimit,
          })
        }
      } catch (e) {
        execLog.warn('Usage threshold notification check failed (non-fatal)', { error: e })
      }
    }

    if (completionPersisted) {
      execLog.debug('Completed workflow execution')
    } else {
      execLog.debug('Preserved competing terminal execution status', {
        requestedStatus: status,
        persistedStatus: updatedLog.status,
      })
    }

    const completedLog: WorkflowExecutionLog = {
      id: updatedLog.id,
      workflowId: updatedLog.workflowId,
      executionId: updatedLog.executionId,
      stateSnapshotId: updatedLog.stateSnapshotId,
      level: updatedLog.level as 'info' | 'error',
      trigger: updatedLog.trigger as ExecutionTrigger['type'],
      startedAt: updatedLog.startedAt.toISOString(),
      endedAt: updatedLog.endedAt?.toISOString() || endedAt,
      totalDurationMs: updatedLog.totalDurationMs || totalDurationMs,
      // Return the full in-memory execution data (cost-stripped, with traceSpans
      // and finalOutput), not the slim externalized row — downstream consumers
      // (notification delivery, events) need the complete payload without an
      // extra storage round-trip.
      executionData: completionPersisted
        ? (completedExecutionData as WorkflowExecutionLog['executionData'])
        : (updatedLog.executionData as WorkflowExecutionLog['executionData']),
      // From the in-memory cost summary (not the deprecated cost jsonb column).
      cost: executionCost as WorkflowExecutionLog['cost'],
      createdAt: updatedLog.createdAt.toISOString(),
    }

    if (completionPersisted) {
      emitExecutionCompletedEvent(completedLog).catch((error) => {
        execLog.error('Failed to emit workspace execution event', { error })
      })
    }

    return {
      ...completedLog,
      persistedStatus: updatedLog.status as CompletedWorkflowExecutionLog['persistedStatus'],
    }
  }

  async getWorkflowExecution(executionId: string): Promise<WorkflowExecutionLog | null> {
    const [workflowLog] = await execDb
      .select()
      .from(workflowExecutionLogs)
      .where(eq(workflowExecutionLogs.executionId, executionId))
      .limit(1)

    if (!workflowLog) return null

    return {
      id: workflowLog.id,
      workflowId: workflowLog.workflowId,
      executionId: workflowLog.executionId,
      stateSnapshotId: workflowLog.stateSnapshotId,
      level: workflowLog.level as 'info' | 'error',
      trigger: workflowLog.trigger as ExecutionTrigger['type'],
      startedAt: workflowLog.startedAt.toISOString(),
      endedAt: workflowLog.endedAt?.toISOString() || workflowLog.startedAt.toISOString(),
      totalDurationMs: workflowLog.totalDurationMs || 0,
      executionData: workflowLog.executionData as WorkflowExecutionLog['executionData'],
      // cost_total projection of the usage_log ledger (not the deprecated jsonb).
      cost: (workflowLog.costTotal != null
        ? { total: Number(workflowLog.costTotal) }
        : null) as WorkflowExecutionLog['cost'],
      createdAt: workflowLog.createdAt.toISOString(),
    }
  }

  /** Extracts the actor from legacy execution data without an attribution snapshot. */
  private extractActorUserId(executionData: unknown): string | null {
    if (!executionData || typeof executionData !== 'object') {
      return null
    }

    const environment = (executionData as { environment?: { userId?: unknown } }).environment
    const userId = environment?.userId

    if (typeof userId !== 'string') {
      return null
    }

    const trimmedUserId = userId.trim()
    return trimmedUserId.length > 0 ? trimmedUserId : null
  }

  private async recordExecutionUsage(
    workflowId: string | null,
    costSummary: {
      totalCost: number
      totalInputCost: number
      totalOutputCost: number
      totalTokens: number
      totalPromptTokens: number
      totalCompletionTokens: number
      baseExecutionCharge: number
      models?: Record<
        string,
        {
          input: number
          output: number
          total: number
          toolCost?: number
          tokens: { input: number; output: number; total: number }
        }
      >
      workflowLedgerModels?: Record<
        string,
        {
          input: number
          output: number
          total: number
          toolCost?: number
          tokens: { input: number; output: number; total: number }
        }
      >
      charges?: Record<string, { total: number }>
    },
    trigger: ExecutionTrigger['type'],
    executionId?: string,
    actorUserId?: string | null,
    /** Exact workspace payer and period captured before execution. */
    billingContext?: BillingContext,
    /**
     * False at a pause boundary. Unbilled (BYOK) lines carry no cost delta to
     * reconcile across boundaries, so they are written once — at the terminal
     * boundary, where the summary already holds the run's cumulative tokens.
     */
    isTerminalBoundary = true,
    /** The run's workspace, read only to explain a missing workflow. */
    workspaceId?: string | null
  ): Promise<ExecutionUsageRecording> {
    const statsLog = logger.withMetadata({ workflowId: workflowId ?? undefined, executionId })

    // The usage ledger (recordUsage below) is written regardless of
    // BILLING_ENABLED so cost is available everywhere (incl. self-hosted).
    // Only enforcement (overage/Stripe) is gated on the flag.
    // Returns the amount actually recorded at THIS boundary (the increment), so
    // callers drive usage-threshold math off the delta rather than the
    // cumulative run total (which would double-count pre-pause cost on resume).

    if (!workflowId) {
      statsLog.debug('Workflow was deleted, skipping usage recording')
      return NO_USAGE_RECORDED
    }

    let recordedIncrement = 0
    let costTotalRefined = false
    let ledgerCurrent = false
    try {
      const [workflowRecord] = await db
        .select()
        .from(workflow)
        .where(eq(workflow.id, workflowId))
        .limit(1)

      if (!workflowRecord) {
        if (await isWorkspaceDeleted(workspaceId)) {
          statsLog.info("Skipped usage recording: the run's workspace was deleted")
        } else {
          statsLog.error('Workflow not found for usage recording')
        }
        return NO_USAGE_RECORDED
      }

      const userId = actorUserId?.trim() || null
      if (!userId) {
        statsLog.error('Missing actor in execution context; skipping usage recording', {
          trigger,
        })
        return NO_USAGE_RECORDED
      }

      // Build the run's *cumulative* target ledger lines from the cost summary.
      // The usage_log is then reconciled to these targets: at each completion
      // boundary (pause or terminal) we record only the increment versus what
      // is already billed for this execution. This bills the full run exactly
      // once across pause/resume without double-charging on resume, and keeps
      // pre-pause work billed even if the run is later abandoned.
      type TargetLine = {
        category: 'model' | 'fixed' | 'tool'
        description: string
        target: number
        metadata?: ModelUsageMetadata | null
      }
      /**
       * Model usage Sim does not charge for — a call funded by the customer's own
       * provider key. `notBilledCost()` zeroes the cost but leaves the span's token
       * counts intact, so these carry real volume with `cost: 0`. Recorded for the
       * organization usage panel; they are never a charge and never a delta.
       */
      type UnbilledLine = {
        description: string
        metadata: ModelUsageMetadata
      }
      const targets: TargetLine[] = []
      const unbilledLines: UnbilledLine[] = []
      const workflowLedgerModels = costSummary.workflowLedgerModels ?? costSummary.models ?? {}
      const totalModelCost = Object.values(costSummary.models ?? {}).reduce(
        (sum, model) => sum + model.total,
        0
      )
      const workflowLedgerModelCost = Object.values(workflowLedgerModels).reduce(
        (sum, model) => sum + model.total,
        0
      )
      const externallyLedgeredModelCost = Math.max(0, totalModelCost - workflowLedgerModelCost)

      if (costSummary.baseExecutionCharge > 0) {
        targets.push({
          category: 'fixed',
          description: 'execution_fee',
          target: costSummary.baseExecutionCharge,
        })
      }

      for (const [modelName, modelData] of Object.entries(workflowLedgerModels)) {
        if (modelData.total > 0) {
          targets.push({
            category: 'model',
            description: modelName,
            target: modelData.total,
            metadata: {
              inputTokens: modelData.tokens.input,
              outputTokens: modelData.tokens.output,
              ...(modelData.toolCost != null &&
                modelData.toolCost > 0 && { toolCost: modelData.toolCost }),
            },
          })
        } else if (modelData.tokens.input > 0 || modelData.tokens.output > 0) {
          unbilledLines.push({
            description: modelName,
            metadata: {
              inputTokens: modelData.tokens.input,
              outputTokens: modelData.tokens.output,
            },
          })
        }
      }

      // Non-model billable charges (standalone hosted-key tool/integration
      // blocks). These derive from already-gated span costs in
      // calculateCostSummary — BYOK'd tools produce no cost upstream, so they
      // never create a row here. Recording them closes the standalone-tool gap
      // so the ledger fully reconciles with the run total (no double charge:
      // agent-embedded tool cost stays folded into its model row).
      if (costSummary.charges) {
        for (const [description, charge] of Object.entries(costSummary.charges)) {
          if (charge.total > 0) {
            targets.push({ category: 'tool', description, target: charge.total })
          }
        }
      }

      // Unbilled rows are reporting-only, so they must never be the reason a run
      // demands billing attribution it does not have: a BYOK-only run without
      // attribution has to bail exactly as it did before unbilled capture existed,
      // or it starts throwing where it previously succeeded. Terminal-only because
      // these lines carry no cost delta to reconcile — they are written once, with
      // the run's cumulative tokens.
      const canRecordUnbilled =
        isTerminalBoundary &&
        unbilledLines.length > 0 &&
        (!workflowRecord.workspaceId || Boolean(billingContext))

      // Bail before requiring billing attribution: a run with no billable target
      // (e.g. a preprocessing-gated run that never executed) writes no ledger row
      // either way, so demanding attribution here would raise a lost-revenue
      // error for a charge that does not exist.
      if (targets.length === 0 && !canRecordUnbilled) {
        statsLog.debug('No cost to record')
        return NO_USAGE_RECORDED
      }

      if (workflowRecord.workspaceId && !billingContext) {
        throw new Error('Billing attribution is required for workspace execution usage')
      }
      const resolvedBillingContext =
        billingContext ?? deriveBillingContext(userId, await getHighestPrioritySubscription(userId))

      // Matches the billedBefore key resolution (toFixed(8)): a delta below this
      // is finer than the idempotency key can distinguish across boundaries, so
      // ignoring it keeps the key and the gate consistent.
      const COST_EPSILON = 1e-8

      // Build the positive-increment ledger entries for a given already-billed
      // snapshot. The eventKey is scoped by the already-billed-so-far amount so
      // increments across boundaries never collide, while a retried boundary
      // (same already-billed) dedups via onConflictDoNothing.
      //
      // Reconciliation keys on `description` (model name / tool name), which is
      // the billing identity — DO NOT normalize or relabel it. Correctness
      // across pause/resume relies on the same usage carrying the same
      // description at every boundary; the paused snapshot retains each block's
      // original model label, so pre-pause cost stays under its original key
      // (delta 0 at terminal) and only genuinely new usage is charged. A future
      // change that relabels historical spans would break this invariant.
      const buildDeltaEntries = (alreadyBilled: Map<string, number>) => {
        const entries: Array<{
          category: 'model' | 'fixed' | 'tool'
          source: 'workflow'
          description: string
          cost: number
          eventKey: string
          metadata?: ModelUsageMetadata | null
        }> = []
        for (const line of targets) {
          const billed = alreadyBilled.get(`${line.category}::${line.description}`) ?? 0
          const delta = line.target - billed
          if (delta <= COST_EPSILON) continue
          entries.push({
            category: line.category,
            source: 'workflow',
            description: line.description,
            cost: delta,
            eventKey: stableEventKey({
              executionId: executionId ?? '',
              category: line.category,
              description: line.description,
              billedBefore: billed.toFixed(8),
            }),
            ...(line.metadata !== undefined ? { metadata: line.metadata } : {}),
          })
        }
        return entries
      }

      /**
       * Zero-cost lines for BYOK models not already recorded for this execution.
       * Unlike the cost path, *presence* — not amount — is the idempotency signal,
       * because these lines never change value once written. The `eventKey` +
       * `onConflictDoNothing` is the real guard; this filter only avoids a
       * pointless insert on a retried terminal boundary.
       */
      const buildUnbilledEntries = (recordedKeys: ReadonlySet<string>) =>
        unbilledLines
          .filter((line) => !recordedKeys.has(`model_unbilled::${line.description}`))
          .map((line) => ({
            category: 'model_unbilled' as const,
            source: 'workflow' as const,
            description: line.description,
            cost: 0,
            eventKey: stableEventKey({
              executionId: executionId ?? '',
              category: 'model_unbilled',
              description: line.description,
            }),
            metadata: line.metadata,
          }))

      if (executionId) {
        // Serialize concurrent completion boundaries for this execution so the
        // read-then-insert reconciliation cannot race. pg_advisory_xact_lock is
        // transaction-scoped (auto-released on commit/rollback, pool-safe) and
        // bounded by lock_timeout. The critical section is one SELECT + one
        // INSERT; the lock is uncontended in the normal (already-serialized)
        // flow and only matters under a cross-process double-completion of the
        // same execution, where it stops a stale already-billed read from
        // dropping the larger delta.
        await dbFor('billing').transaction(async (tx) => {
          await tx.execute(
            sql`select set_config('lock_timeout', ${`${USAGE_RECONCILE_LOCK_TIMEOUT_MS}ms`}, true)`
          )
          await acquireAdvisoryXactLock(tx, 'execution_usage_reconcile', executionId)

          // Already-billed for this execution, scoped to the rows this path owns
          // (source='workflow') so a same-executionId row from another source
          // can't suppress a charge.
          const billedRows = await tx
            .select({
              category: usageLog.category,
              description: usageLog.description,
              cost: sql<string>`COALESCE(SUM(${usageLog.cost}), 0)`,
            })
            .from(usageLog)
            .where(and(eq(usageLog.executionId, executionId), eq(usageLog.source, 'workflow')))
            .groupBy(usageLog.category, usageLog.description)

          const alreadyBilled = new Map<string, number>()
          const recordedKeys = new Set<string>()
          for (const row of billedRows) {
            const key = `${row.category}::${row.description}`
            alreadyBilled.set(key, Number.parseFloat(row.cost ?? '0'))
            recordedKeys.add(key)
          }

          const entries = buildDeltaEntries(alreadyBilled)
          const unbilledEntries = canRecordUnbilled ? buildUnbilledEntries(recordedKeys) : []
          const allEntries = [...entries, ...unbilledEntries]
          if (allEntries.length > 0) {
            await recordUsage({
              userId,
              entries: allEntries,
              workspaceId: workflowRecord.workspaceId ?? undefined,
              workflowId,
              executionId,
              tx,
              billingEntity: resolvedBillingContext.billingEntity,
              billingPeriod: resolvedBillingContext.billingPeriod,
            })
            // Billable deltas only: unbilled lines cost 0, and the caller drives
            // usage-threshold math off this number.
            recordedIncrement = entries.reduce((acc, e) => acc + e.cost, 0)

            // Refine cost_total to the EXACT post-reconciliation ledger sum,
            // inside the same advisory-locked tx so it is atomic with the inserts
            // and can't be clobbered by a concurrent boundary. Exact by
            // construction: under the lock no delta collides, so the new sum is
            // the prior workflow-source sum plus the deltas just inserted. This
            // supersedes the main-transaction GREATEST baseline except when the
            // display total contains Mothership cost owned by the worker's update-cost callback.
            //
            // Gated on billable deltas: a boundary that only wrote zero-cost
            // unbilled rows has changed no cost, and must not restate cost_total.
            if (entries.length > 0) {
              const ledgerSum =
                [...alreadyBilled.values()].reduce((acc, v) => acc + v, 0) + recordedIncrement
              const displayedCostTotal =
                externallyLedgeredModelCost > 0 ? costSummary.totalCost : ledgerSum
              await tx
                .update(workflowExecutionLogs)
                .set({ costTotal: displayedCostTotal.toString() })
                .where(eq(workflowExecutionLogs.executionId, executionId))
              costTotalRefined = true
            }
          }
        })
      } else {
        // No execution scope to reconcile/lock against (not expected at a
        // workflow completion): record the full targets directly.
        const entries = buildDeltaEntries(new Map())
        const allEntries = [
          ...entries,
          ...(canRecordUnbilled ? buildUnbilledEntries(new Set()) : []),
        ]
        if (allEntries.length > 0) {
          await recordUsage({
            userId,
            entries: allEntries,
            workspaceId: workflowRecord.workspaceId ?? undefined,
            workflowId,
            billingEntity: resolvedBillingContext.billingEntity,
            billingPeriod: resolvedBillingContext.billingPeriod,
          })
          recordedIncrement = entries.reduce((acc, e) => acc + e.cost, 0)
        }
      }

      ledgerCurrent = true
      // Enforcement only when billing is enabled: the ledger above is always
      // written, but overage/Stripe billing is gated on BILLING_ENABLED.
      if (isBillingEnabled) {
        await checkAndBillPayerOverageThreshold(resolvedBillingContext.billingEntity)
      }
    } catch (error) {
      // Swallowed so a billing-write failure never fails the execution. The
      // reconciliation self-heals on a later boundary; a TERMINAL-boundary
      // failure leaves the run under-billed (and cost_total may then exceed
      // SUM(usage_log)), so log loudly enough to alert / reconcile out of band.
      statsLog.error(
        'Failed to record execution usage to usage_log ledger; charge may be unbilled',
        {
          cause: describeError(error),
          actorUserId,
          costSummary,
        }
      )
    }

    return { recordedIncrement, costTotalRefined, ledgerCurrent }
  }

  /**
   * Extract file references from execution trace spans, final output, and workflow input
   */
  private extractFilesFromExecution(
    traceSpans?: any[],
    finalOutput?: any,
    workflowInput?: any
  ): any[] {
    const files: any[] = []
    const seenFileIds = new Set<string>()
    const seenObjects = new WeakSet<object>()

    // Helper function to extract files from any object
    const extractFilesFromObject = (obj: any, source: string) => {
      if (!obj || typeof obj !== 'object') return
      if (seenObjects.has(obj)) return
      seenObjects.add(obj)

      // Check if this object has files property
      if (Array.isArray(obj.files)) {
        for (const file of obj.files) {
          if (file?.name && file.key && file.id) {
            if (!seenFileIds.has(file.id)) {
              seenFileIds.add(file.id)
              files.push(recordedFile(file))
            }
          }
        }
      }

      // Check if this object has attachments property (for Gmail and other tools)
      if (Array.isArray(obj.attachments)) {
        for (const file of obj.attachments) {
          if (file?.name && file.key && file.id) {
            if (!seenFileIds.has(file.id)) {
              seenFileIds.add(file.id)
              files.push(recordedFile(file))
            }
          }
        }
      }

      // Check if this object itself is a file reference
      if (obj.name && obj.key && typeof obj.size === 'number') {
        if (!obj.id) {
          logger.warn(`File object missing ID, skipping: ${obj.name}`)
          return
        }

        if (!seenFileIds.has(obj.id)) {
          seenFileIds.add(obj.id)
          files.push({
            ...recordedFile(obj),
            uploadedAt: obj.uploadedAt,
            expiresAt: obj.expiresAt,
            storageProvider: obj.storageProvider,
            bucketName: obj.bucketName,
          })
        }
      }

      // Recursively check nested objects and arrays
      if (Array.isArray(obj)) {
        obj.forEach((item, index) => extractFilesFromObject(item, `${source}[${index}]`))
      } else if (typeof obj === 'object') {
        Object.entries(obj).forEach(([key, value]) => {
          extractFilesFromObject(value, `${source}.${key}`)
        })
      }
    }

    // Extract files from trace spans
    if (traceSpans && Array.isArray(traceSpans)) {
      traceSpans.forEach((span, index) => {
        extractFilesFromObject(span, `trace_span_${index}`)
      })
    }

    // Extract files from final output
    if (finalOutput) {
      extractFilesFromObject(finalOutput, 'final_output')
    }

    // Extract files from workflow input
    if (workflowInput) {
      extractFilesFromObject(workflowInput, 'workflow_input')
    }

    logger.debug(`Extracted ${files.length} file(s) from execution`, {
      fileNames: files.map((f) => f.name),
    })

    return files
  }
}

export const executionLogger = new ExecutionLogger()
