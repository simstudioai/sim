import type { WorkflowExecutionPrincipal } from '@sim/auth/principal'
import type { workflow as workflowTable } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { generateId, isValidUuid } from '@sim/utils/id'
import type { BlockState, WorkflowState } from '@sim/workflow-types/workflow'
import type { V2WorkflowRunNotice } from '@/lib/api/contracts/v2/workflows'
import { releaseExecutionSlot } from '@/lib/billing/calculations/usage-reservation'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import { logFailureOnce } from '@/lib/core/errors/failure-log'
import { createTimeoutAbortController, getTimeoutErrorMessage } from '@/lib/core/execution-limits'
import { SSE_HEADERS } from '@/lib/core/utils/sse'
import { PayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { personalEnvLender } from '@/lib/environment/utils'
import { validateCallChain } from '@/lib/execution/call-chain'
import {
  registerManualExecutionAborter,
  unregisterManualExecutionAborter,
} from '@/lib/execution/manual-cancellation'
import { containsLargeValueRef } from '@/lib/execution/payloads/large-value-ref'
import { compactExecutionPayload } from '@/lib/execution/payloads/serializer'
import { preprocessExecution } from '@/lib/execution/preprocessing'
import { LoggingSession } from '@/lib/logs/execution/logging-session'
import type { TraceSpan } from '@/lib/logs/types'
import { MAX_MCP_WORKFLOW_RESPONSE_BYTES } from '@/lib/mcp/constants'
import { hydrateUserFilesWithBase64 } from '@/lib/uploads/utils/user-file-base64.server'
import type { SideEffectsSummary, WriteStubPolicy } from '@/lib/workflows/dry-run'
import { enqueueWorkflowExecution } from '@/lib/workflows/executor/enqueue-execution'
import { executeWorkflow } from '@/lib/workflows/executor/execute-workflow'
import { executeWorkflowCore } from '@/lib/workflows/executor/execution-core'
import {
  claimExecutionId,
  type ExecutionIdClaim,
  hasDurableExecutionOwner,
  releaseExecutionIdClaim,
} from '@/lib/workflows/executor/execution-id-claim'
import { handlePostExecutionPauseState } from '@/lib/workflows/executor/pause-persistence'
import { collectRunNotices } from '@/lib/workflows/executor/run-notices'
import { type RunPause, runPauseOf } from '@/lib/workflows/executor/run-pause'
import {
  loadDeployedWorkflowState,
  loadWorkflowDeploymentVersionState,
  loadWorkflowFromNormalizedTables,
  type NormalizedWorkflowData,
} from '@/lib/workflows/persistence/utils'
import { shouldEmitAgentStreamEvents } from '@/lib/workflows/streaming/agent-stream-protocol'
import {
  type ParsedOutputSelector,
  parseInternalOutputSelector,
} from '@/lib/workflows/streaming/output-selector'
import { resolveOutputSelectors } from '@/lib/workflows/streaming/resolve-output-selectors'
import {
  agentStreamProtocolResponseHeaders,
  createStreamingResponse,
} from '@/lib/workflows/streaming/streaming'
import { workflowHasResponseBlock } from '@/lib/workflows/utils'
import { normalizeName } from '@/executor/constants'
import { ExecutionSnapshot } from '@/executor/execution/snapshot'
import type {
  ExecutionMetadata,
  RunOverrides,
  SerializableExecutionState,
} from '@/executor/execution/types'
import type { BlockLog, NormalizedBlockOutput } from '@/executor/types'
import {
  classifyExecutionError,
  hasExecutionResult,
  type StructuredExecutionError,
} from '@/executor/utils/errors'
import type { ResolvedSecretTraceProvenanceV1 } from '@/executor/utils/resolved-secret-trace-registry'
import { findRerunStartBlockId } from '@/executor/utils/run-from-block'
import type { CoreTriggerType } from '@/stores/logs/filters/types'

const logger = createLogger('WorkflowExecuteService')

const EXECUTION_ID_CLAIM_ATTEMPTS = 3

type WorkflowRecord = typeof workflowTable.$inferSelect

/**
 * Sync workflow execution as a callable service — the orchestration the v1
 * execute route holds inline (call-chain guard, execution-id claim,
 * LoggingSession, preprocessing/billing, deployed-state load, file-field
 * processing, timeout-bound core execution, output compaction), composed from
 * the same libs, for v2 and in-process internal callers (MCP bridge). Manual and
 * entry-point controls are trusted, server-derived options; HTTP callers never
 * supply executor state or snapshots directly.
 */
export interface ExecuteWorkflowServiceParams {
  workflowId: string
  principal: WorkflowExecutionPrincipal
  /** Authenticated user driving actor resolution in preprocessing. */
  userId: string
  input: unknown
  /** Server-derived caller class — never a wire field. */
  triggerType: CoreTriggerType
  requestId: string
  /** Caller-supplied idempotent execution id; a reused id fails with `conflict`. */
  executionId?: string
  callChain?: string[]
  useAuthenticatedUserAsActor?: boolean
  /** Anonymous public-API run (see {@link ExecutionMetadata.isPublicApiAccess}). */
  isPublicApiAccess?: boolean
  /** Pre-fetched workflow row (already authorized by the caller). */
  workflowRecord?: WorkflowRecord
  upstreamBillingAttribution?: BillingAttributionSnapshot
  /**
   * Run this deployment version instead of the active one (MCP bridge, v2 execute
   * with `version`). The id must already be validated against `workflowId`.
   */
  deploymentVersionId?: string
  includeFileBase64?: boolean
  base64MaxBytes?: number
  selectedOutputs?: string[]
  /** MCP behavior: 413-style failure instead of large-value refs in output. */
  rejectLargeInlineOutput?: boolean
  /** Which rate-limit bucket preprocessing debits. */
  rateLimitCounter?: 'sync' | 'async'
  /** Optional caller-requested async cap in seconds, bounded by preprocessing policy. */
  requestedTimeoutSeconds?: number
  /** Outer request signal; aborting cancels the run (client disconnect). */
  abortSignal?: AbortSignal
  /**
   * `sync` (default): run to completion and return the result resource.
   * `async`: enqueue and return the queue receipt.
   * `stream`: return an SSE Response (agent-stream protocol negotiated from
   * `requestHeaders`).
   * `sync-result-stream`: start the same work as `sync` and return its pending
   * result so an HTTP surface can emit transport heartbeats while it runs.
   */
  mode?: 'sync' | 'async' | 'stream' | 'sync-result-stream'
  /**
   * The caller may stop waiting before the run settles, leaving it running in this
   * process. Such a run is admitted like an async one (async rate bucket, reservation,
   * and timeout), never ends with its caller (so it takes no `abortSignal`), and
   * registers an in-process aborter so a run cancel reaches it directly in this process. Its
   * execution is otherwise the sync run's own, so a pause resumes as a sync run's does.
   * Requires `sync-result-stream`, whose pending result the caller stops awaiting.
   */
  detachable?: boolean
  /** Original request headers — stream-protocol negotiation only. */
  requestHeaders?: Headers
  includeThinking?: boolean
  includeToolCalls?: boolean
  /** Execute the current saved state manually instead of the active deployment. */
  useDraftState?: boolean
  /**
   * The saved state the application use case loaded to choose and validate the entry
   * point. Requires `useDraftState`; the run executes this same snapshot instead of
   * reading the draft tables again.
   */
  draftState?: NormalizedWorkflowData
  /** Explicit trigger entry point selected and validated by the application use case. */
  triggerBlockId?: string
  /** Trusted prior-run snapshot resolved by the application use case. */
  runFromBlock?: {
    startBlockId: string
    sourceSnapshot: SerializableExecutionState
    sourceExecutionId: string
    /** Mocked upstream outputs (block name/id → output object) overlaid on the snapshot. */
    variableInputs?: Record<string, unknown>
  }
  /** Saved block after which execution stops, validated by the application use case. */
  stopAfterBlockId?: string
  /**
   * A dry run's side-effect policy, built by the application use case: writes are answered with
   * placeholders, and what each would have sent is returned as the run's `sideEffects`, failed
   * runs included. Requires `useDraftState` and a `sync` or non-detachable `sync-result-stream`
   * run that returns its whole result, never rejecting a large inline response.
   */
  sideEffectPolicy?: WriteStubPolicy
}

export interface ExecuteWorkflowServiceFailure {
  kind: 'precheck' | 'conflict' | 'input' | 'aborted' | 'output_too_large' | 'infra'
  message: string
  statusCode: number
  code?: string
  retryAfterMs?: number
  /** Present when an execution identity was already minted (conflict/ambiguous cases). */
  executionId?: string
}

export interface ExecuteWorkflowServiceRun {
  ok: true
  executionId: string
  workflowId: string
  status: 'completed' | 'failed' | 'paused' | 'cancelled'
  /** Why a `cancelled`/`failed` terminal state occurred, when signal-driven. */
  aborted: 'client' | 'timeout' | null
  output: NormalizedBlockOutput | undefined
  error: StructuredExecutionError | null
  /** Where a run-from-block rerun of the failure starts in the graph the run executed; see {@link findRerunStartBlockId}. */
  rerunFromBlockId?: string
  /** Outputs of the blocks named by `selectedOutputs`, keyed by the caller's selector strings. */
  blockOutputs?: Record<string, unknown> | null
  /** Trusted execution-local catalog used by internal callers to project model-visible output. */
  resolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
  hasResponseBlock: boolean
  startedAt?: string
  endedAt?: string
  durationMs?: number
  /** The execution timeout applied to the run in milliseconds; `0` means untimed. */
  executionTimeoutMs: number
  /** Where a `paused` run waits; absent otherwise. */
  paused?: RunPause | null
  /** What a dry run did with each write it reached; absent for any other run. */
  sideEffects?: SideEffectsSummary
  /** A dry run's overrides, which a rerun of it passes again; absent otherwise. */
  overrides?: RunOverrides
  /** What the run met that its status and output do not show, once each; see {@link collectRunNotices}. */
  notices?: V2WorkflowRunNotice[]
}

/** A run's result before the applied timeout is stamped onto it. */
type UnstampedTerminalResult =
  Omit<ExecuteWorkflowServiceRun, 'executionTimeoutMs'> | ExecuteWorkflowServiceFailureResult

interface ExecuteWorkflowServiceQueued {
  ok: true
  queued: true
  executionId: string
  jobId: string
  /** The execution timeout the queued run will run under in milliseconds; `0` means untimed. */
  executionTimeoutMs: number
}

interface ExecuteWorkflowServiceStream {
  ok: true
  stream: Response
  executionId: string
}

/**
 * A prepared synchronous run that a streaming surface can present while the
 * exact same execution promise used by `sync` is pending.
 */
export interface ExecuteWorkflowServicePendingRun {
  ok: true
  executionId: string
  pending: Promise<ExecuteWorkflowServiceTerminalResult>
  /** Resolves once the run can be found by its id; never, when its log could not start. */
  logged: Promise<void>
  cancel: () => void
  /** The execution timeout applied to the run in milliseconds; `0` means untimed. */
  executionTimeoutMs: number
}

export interface ExecuteWorkflowServiceFailureResult {
  ok: false
  failure: ExecuteWorkflowServiceFailure
}

export type ExecuteWorkflowServiceTerminalResult =
  ExecuteWorkflowServiceRun | ExecuteWorkflowServiceFailureResult

export type ExecuteWorkflowServiceResult =
  | ExecuteWorkflowServiceTerminalResult
  | ExecuteWorkflowServiceQueued
  | ExecuteWorkflowServiceStream
  | ExecuteWorkflowServicePendingRun

export type ExecuteWorkflowServiceImmediateResult = Exclude<
  ExecuteWorkflowServiceResult,
  ExecuteWorkflowServicePendingRun
>

/** Where a rerun of the block `error` attributes starts in the run's `blocks`, when it names one. */
function rerunStartOf(
  error: StructuredExecutionError | null,
  blocks: Record<string, unknown>
): string | undefined {
  return error?.blockId ? findRerunStartBlockId(error.blockId, blocks) : undefined
}

/** The label a response too large to return inline is rejected under. */
const WORKFLOW_RESPONSE_LABEL = 'Workflow execution response'

function failure(f: ExecuteWorkflowServiceFailure): ExecuteWorkflowServiceFailureResult {
  return { ok: false, failure: f }
}

async function compactServiceOutput<T>(
  value: T,
  context: {
    workspaceId: string
    workflowId: string
    executionId: string
    userId: string
    rejectLargeInlineOutput: boolean
  }
): Promise<T> {
  const compacted = await compactExecutionPayload(value, {
    workspaceId: context.workspaceId,
    workflowId: context.workflowId,
    executionId: context.executionId,
    userId: context.userId,
    preserveUserFileBase64: true,
    preserveRoot: !context.rejectLargeInlineOutput,
    rejectLargeValues: context.rejectLargeInlineOutput,
    rejectLargeValueLabel: WORKFLOW_RESPONSE_LABEL,
    thresholdBytes: context.rejectLargeInlineOutput ? MAX_MCP_WORKFLOW_RESPONSE_BYTES : undefined,
    requireDurable: true,
  })

  if (context.rejectLargeInlineOutput && containsLargeValueRef(compacted)) {
    throw new PayloadSizeLimitError({
      label: WORKFLOW_RESPONSE_LABEL,
      maxBytes: MAX_MCP_WORKFLOW_RESPONSE_BYTES,
      observedBytes: MAX_MCP_WORKFLOW_RESPONSE_BYTES + 1,
    })
  }

  return compacted
}

export function executeWorkflowService(
  params: ExecuteWorkflowServiceParams & { mode: 'sync-result-stream' }
): Promise<ExecuteWorkflowServicePendingRun | ExecuteWorkflowServiceFailureResult>
export function executeWorkflowService(
  params: ExecuteWorkflowServiceParams & { mode?: 'sync' | 'async' | 'stream' }
): Promise<ExecuteWorkflowServiceImmediateResult>
export function executeWorkflowService(
  params: ExecuteWorkflowServiceParams
): Promise<ExecuteWorkflowServiceResult>
export async function executeWorkflowService(
  params: ExecuteWorkflowServiceParams
): Promise<ExecuteWorkflowServiceResult> {
  const {
    workflowId,
    principal,
    userId,
    input,
    triggerType,
    requestId,
    callChain,
    useAuthenticatedUserAsActor = false,
    isPublicApiAccess = false,
    workflowRecord,
    upstreamBillingAttribution,
    deploymentVersionId,
    includeFileBase64 = true,
    base64MaxBytes,
    selectedOutputs = [],
    rejectLargeInlineOutput = false,
    rateLimitCounter = 'sync',
    requestedTimeoutSeconds,
    abortSignal,
    mode = 'sync',
    requestHeaders,
    includeThinking = false,
    includeToolCalls = false,
    useDraftState = false,
    draftState,
    triggerBlockId,
    runFromBlock,
    stopAfterBlockId,
    detachable = false,
    sideEffectPolicy,
  } = params

  let reqLogger = logger.withMetadata({ requestId, workflowId, userId })

  if (useDraftState && mode === 'async') {
    return failure({
      kind: 'precheck',
      message: 'Manual execution does not support async mode',
      statusCode: 400,
    })
  }
  if (useDraftState && deploymentVersionId) {
    throw new Error('Manual execution cannot be pinned to a deployment version')
  }
  if (runFromBlock && !useDraftState) {
    throw new Error('Run-from-block requires manual execution state')
  }
  if (stopAfterBlockId && !useDraftState) {
    throw new Error('Stop-after-block requires manual execution state')
  }
  if (draftState && !useDraftState) {
    throw new Error('A preloaded draft state requires manual execution state')
  }
  if (sideEffectPolicy && !useDraftState) {
    throw new Error('A dry run requires manual execution state')
  }
  if (sideEffectPolicy && (mode === 'stream' || detachable || rejectLargeInlineOutput)) {
    throw new Error('A dry run returns its side effects with the whole result it waits for')
  }
  if (detachable && (mode !== 'sync-result-stream' || abortSignal)) {
    throw new Error('A detachable run returns its pending result and outlives its request')
  }
  const executionType = mode === 'async' || detachable ? 'async' : 'sync'

  if (callChain) {
    const chainError = validateCallChain(callChain)
    if (chainError) {
      return failure({ kind: 'precheck', message: chainError, statusCode: 409 })
    }
  }

  const callerProvidedExecutionId = Boolean(params.executionId)
  let executionId = params.executionId ?? generateId()
  reqLogger = reqLogger.withMetadata({ executionId })

  let executionIdClaim: ExecutionIdClaim | null = null
  let executionIdClaimCommitted = false
  let executionIdClaimTransferred = false

  const settleExecutionIdClaim = async () => {
    if (!executionIdClaim || executionIdClaimCommitted) return

    try {
      executionIdClaimCommitted = await hasDurableExecutionOwner(executionId)
    } catch (error) {
      executionIdClaimCommitted = true
      reqLogger.warn('Unable to verify execution ID ownership; retaining claim', {
        error: toError(error).message,
        executionId,
      })
    }

    if (executionIdClaimCommitted) return
    try {
      await releaseExecutionIdClaim(executionIdClaim)
      executionIdClaim = null
    } catch (error) {
      reqLogger.warn('Failed to release pre-start execution ID claim', {
        error: toError(error).message,
        executionId,
      })
    }
  }

  try {
    try {
      for (let attempt = 1; attempt <= EXECUTION_ID_CLAIM_ATTEMPTS; attempt++) {
        executionIdClaim = await claimExecutionId(executionId)
        if (executionIdClaim || callerProvidedExecutionId) break
        if (attempt < EXECUTION_ID_CLAIM_ATTEMPTS) {
          executionId = generateId()
          reqLogger = reqLogger.withMetadata({ executionId })
        }
      }
    } catch (error) {
      reqLogger.error('Failed to claim workflow execution ID', {
        error: getErrorMessage(error),
      })
      return failure({
        kind: 'infra',
        message: 'Workflow execution identity is temporarily unavailable',
        statusCode: 503,
      })
    }

    if (!executionIdClaim) {
      if (callerProvidedExecutionId) {
        return failure({
          kind: 'conflict',
          message: 'Execution ID has already been used',
          statusCode: 409,
          code: 'EXECUTION_ID_CONFLICT',
          executionId,
        })
      }
      reqLogger.error('Failed to allocate a unique server execution ID')
      return failure({
        kind: 'infra',
        message: 'Unable to allocate workflow execution identity',
        statusCode: 503,
      })
    }

    const loggingSession = new LoggingSession(workflowId, executionId, triggerType, requestId)

    const preprocessResult = await preprocessExecution({
      workflowId,
      userId,
      triggerType,
      executionId,
      requestId,
      checkDeployment: !useDraftState,
      // A draft run is unmetered like the editor's, under `manual` or, for a dry run, `test`.
      ...(useDraftState ? { checkRateLimit: false } : {}),
      rateLimitCounter: detachable ? 'async' : rateLimitCounter,
      loggingSession,
      useAuthenticatedUserAsActor,
      workflowRecord,
      billingAttribution: upstreamBillingAttribution,
      executionType,
      requestedTimeoutSeconds,
    })

    if (!preprocessResult.success) {
      const preprocessError = preprocessResult.error
      return failure({
        kind: 'precheck',
        message: preprocessError.message,
        statusCode: preprocessError.statusCode,
        code: preprocessError.code,
        retryAfterMs: preprocessError.retryAfterMs,
      })
    }

    // Preprocessing reserved an admission slot (released when the LoggingSession
    // finalizes). Any path that exits before execution starts must release it
    // here, or the slot leaks until its TTL and wrongly throttles later runs.
    if (abortSignal?.aborted) {
      await releaseExecutionSlot(executionId)
      return failure({ kind: 'aborted', message: 'Client cancelled request', statusCode: 499 })
    }

    const actorUserId = preprocessResult.actorUserId
    const workflow = preprocessResult.workflowRecord
    const billingAttribution = preprocessResult.billingAttribution
    const workspaceId = workflow.workspaceId
    if (!workspaceId) {
      await releaseExecutionSlot(executionId)
      return failure({
        kind: 'infra',
        message: 'Invalid execution context returned by preprocessing',
        statusCode: 500,
      })
    }
    reqLogger = reqLogger.withMetadata({ workspaceId, userId: actorUserId })

    if (mode === 'async') {
      const enqueue = await enqueueWorkflowExecution({
        requestId,
        workflowId,
        principal,
        userId: actorUserId,
        billingAttribution,
        workspaceId,
        input,
        triggerType,
        executionId,
        callChain,
        enforceCredentialAccess: useAuthenticatedUserAsActor,
        isPublicApiAccess,
        executionTimeoutMs: preprocessResult.executionTimeout.async,
        pinnedDeploymentVersionId: deploymentVersionId,
      })
      executionIdClaimCommitted = enqueue.retainExecutionClaim
      if (enqueue.outcome === 'rejected') {
        return failure({
          kind: 'infra',
          message: 'Failed to queue async execution',
          statusCode: 500,
        })
      }
      if (enqueue.outcome === 'ambiguous') {
        return failure({
          kind: 'infra',
          message: 'Async execution queue acceptance could not be confirmed',
          statusCode: 503,
          code: 'ASYNC_ENQUEUE_AMBIGUOUS',
          executionId,
        })
      }
      return {
        ok: true,
        queued: true,
        executionId,
        jobId: enqueue.jobId,
        executionTimeoutMs: preprocessResult.executionTimeout.async,
      }
    }

    const processedInput = input
    let workflowVariables: Record<string, unknown> = {}
    let workflowBlocks: Record<string, unknown> = {}
    let workflowEdges: WorkflowState['edges'] = []
    try {
      const workflowData = useDraftState
        ? (draftState ?? (await loadWorkflowFromNormalizedTables(workflowId)))
        : deploymentVersionId
          ? await loadWorkflowDeploymentVersionState(workflowId, deploymentVersionId, workspaceId)
          : await loadDeployedWorkflowState(workflowId, workspaceId)

      if (useDraftState && !workflowData) {
        await releaseExecutionSlot(executionId)
        return failure({
          kind: 'input',
          message: `Workflow ${workflowId} has no saved state to run manually`,
          statusCode: 400,
        })
      }

      if (abortSignal?.aborted) {
        await releaseExecutionSlot(executionId)
        return failure({ kind: 'aborted', message: 'Client cancelled request', statusCode: 499 })
      }

      if (workflowData) {
        workflowBlocks = workflowData.blocks
        workflowEdges = workflowData.edges
        workflowVariables =
          ('variables' in workflowData
            ? (workflowData.variables as Record<string, unknown> | undefined)
            : undefined) ??
          (workflow.variables as Record<string, unknown> | null) ??
          {}
      } else {
        workflowVariables = (workflow.variables as Record<string, unknown> | null) ?? {}
      }
    } catch (fileError) {
      reqLogger.error('Failed to process input file fields', { error: fileError })
      executionIdClaimCommitted = await loggingSession.safeStart({
        userId: actorUserId,
        billingAttribution,
        workspaceId,
        variables: {},
      })
      await loggingSession.safeCompleteWithError({
        error: {
          message: `File processing failed: ${getErrorMessage(fileError, 'Unable to process input files')}`,
          stackTrace: fileError instanceof Error ? fileError.stack : undefined,
        },
        traceSpans: [],
      })
      return failure({
        kind: 'input',
        message: `File processing failed: ${getErrorMessage(fileError, 'Unable to process input files')}`,
        statusCode: 400,
      })
    }

    /**
     * Validated before the run starts, for the sync path as much as the stream:
     * a selector whose block does not exist is a caller mistake to answer with a
     * 400 up front, not a run to execute and then answer with a silently emptier
     * `blockOutputs`.
     */
    let resolvedSelectedOutputs: string[] | undefined
    try {
      resolvedSelectedOutputs = await resolveOutputIds(
        selectedOutputs,
        workflowBlocks,
        isPublicApiAccess ? { edges: workflowEdges } : undefined
      )
    } catch (error) {
      await releaseExecutionSlot(executionId)
      return failure({
        kind: 'input',
        message: `Invalid selectedOutputs: ${getErrorMessage(error)}`,
        statusCode: 400,
      })
    }

    if (mode === 'stream') {
      const streamWorkflow = {
        id: workflow.id,
        /**
         * The owner, not the actor: `executeWorkflow` reads this one field to set
         * `workflowUserId`, which is the personal-environment fallback for runs with
         * no identifiable caller. Passing the actor here made the streaming path
         * resolve the actor where the JSON path resolves the owner.
         */
        userId: workflow.userId,
        ownerIsStandIn: workflow.ownerIsStandIn,
        workspaceId,
        isDeployed: workflow.isDeployed,
        variables: workflowVariables,
      }
      const headers = requestHeaders ?? new Headers()
      const agentEvents = shouldEmitAgentStreamEvents({
        includeThinking,
        includeToolCalls,
        requestHeaders: headers,
      })

      const stream = await createStreamingResponse({
        requestId,
        streamConfig: {
          selectedOutputs: resolvedSelectedOutputs,
          isSecureMode: false,
          workflowTriggerType: 'api',
          includeFileBase64,
          base64MaxBytes,
          timeoutMs: preprocessResult.executionTimeout?.sync,
          includeThinking,
          includeToolCalls,
        },
        executionId,
        largeValueExecutionIds: [executionId],
        largeValueKeys: [],
        fileKeys: [],
        workspaceId,
        workflowId,
        userId: actorUserId,
        principal,
        allowLargeValueWorkflowScope: false,
        requestSignal: abortSignal,
        requestHeaders: headers,
        executeFn: async ({ onStream, onBlockComplete, abortSignal: streamAbortSignal }) =>
          executeWorkflow(
            streamWorkflow,
            requestId,
            processedInput,
            actorUserId,
            {
              enabled: true,
              selectedOutputs: resolvedSelectedOutputs,
              isSecureMode: false,
              workflowTriggerType: triggerType,
              triggerBlockId,
              useDraftState,
              draftState,
              pinnedDeploymentVersionId: deploymentVersionId,
              runFromBlock,
              stopAfterBlockId,
              onStream,
              onBlockComplete: (blockId, data) =>
                onBlockComplete(blockId, data.output, data.outputBlockId),
              skipLoggingComplete: true,
              includeFileBase64,
              base64MaxBytes,
              abortSignal: streamAbortSignal,
              executionMode: 'stream',
              principal,
              enforceCredentialAccess: useAuthenticatedUserAsActor,
              isPublicApiAccess,
              billingAttribution,
              largeValueKeys: [],
              fileKeys: [],
              includeThinking,
              includeToolCalls,
              agentEvents,
            },
            executionId
          ),
      })

      executionIdClaimCommitted = true
      return {
        ok: true,
        executionId,
        stream: new Response(stream, {
          status: 200,
          headers: {
            ...SSE_HEADERS,
            // Echo the negotiated stream protocol (same as the chat and v1 routes).
            ...agentStreamProtocolResponseHeaders({ requestHeaders: headers }),
          },
        }),
      }
    }

    const metadata: ExecutionMetadata = {
      requestId,
      executionId,
      workflowId,
      workspaceId,
      userId: actorUserId,
      principal,
      billingAttribution,
      workflowUserId: personalEnvLender(workflow),
      triggerType,
      triggerBlockId,
      useDraftState,
      pinnedDeploymentVersionId: deploymentVersionId,
      startTime: new Date().toISOString(),
      isClientSession: false,
      enforceCredentialAccess: useAuthenticatedUserAsActor,
      isPublicApiAccess,
      largeValueExecutionIds: [executionId],
      largeValueKeys: [],
      fileKeys: [],
      allowLargeValueWorkflowScope: false,
      callChain,
      executionMode: 'sync',
      ...(sideEffectPolicy ? { overrides: sideEffectPolicy.overrides() } : {}),
    }

    const executionTimeoutMs = preprocessResult.executionTimeout?.[executionType] ?? 0
    const timeoutController = createTimeoutAbortController(executionTimeoutMs)
    let requestAborted = false
    const abortFromRequest = () => {
      requestAborted = true
      timeoutController.abort()
    }
    if (abortSignal?.aborted) {
      abortFromRequest()
    } else {
      abortSignal?.addEventListener('abort', abortFromRequest)
    }
    const isRequestAborted = () => requestAborted || Boolean(abortSignal?.aborted)

    const compactionContext = {
      workspaceId,
      workflowId,
      executionId,
      userId: actorUserId,
      rejectLargeInlineOutput,
    }

    /** The failure a response too large to return inline maps to; null for any other error. */
    const responseTooLarge = (error: unknown): ExecuteWorkflowServiceFailureResult | null =>
      error instanceof PayloadSizeLimitError &&
      rejectLargeInlineOutput &&
      error.label === WORKFLOW_RESPONSE_LABEL
        ? failure({
            kind: 'output_too_large',
            message: `${WORKFLOW_RESPONSE_LABEL} exceeds maximum size`,
            statusCode: 413,
            code: 'workflow_response_too_large',
            executionId,
          })
        : null

    const runSynchronousWorkflow = async (): Promise<UnstampedTerminalResult> => {
      if (detachable) registerManualExecutionAborter(executionId, timeoutController.abort)
      try {
        const snapshot = new ExecutionSnapshot(
          metadata,
          workflow,
          processedInput,
          workflowVariables,
          resolvedSelectedOutputs
        )

        const result = await executeWorkflowCore({
          snapshot,
          callbacks: {},
          loggingSession,
          includeFileBase64,
          base64MaxBytes,
          abortSignal: timeoutController.signal,
          runFromBlock,
          stopAfterBlockId,
          draftState,
          sideEffects: sideEffectPolicy,
        })

        await handlePostExecutionPauseState({ result, workflowId, executionId, loggingSession })

        if (
          result.status === 'cancelled' &&
          isRequestAborted() &&
          !timeoutController.isTimedOut()
        ) {
          reqLogger.info('Execution cancelled by client disconnect')
          await loggingSession.markAsFailed('Client cancelled request')
          return {
            ok: true,
            executionId,
            workflowId,
            status: 'cancelled',
            aborted: 'client',
            output: undefined,
            error: { message: 'Client cancelled request', code: 'CANCELLED' },
            resolvedSecretTraceProvenance: result.executionState?.resolvedSecretTraceProvenance,
            hasResponseBlock: false,
          }
        }

        if (
          result.status === 'cancelled' &&
          timeoutController.isTimedOut() &&
          timeoutController.timeoutMs
        ) {
          const timeoutErrorMessage = getTimeoutErrorMessage(timeoutController.timeoutMs)
          reqLogger.info('Execution timed out', { timeoutMs: timeoutController.timeoutMs })
          await loggingSession.markAsFailed(timeoutErrorMessage)
          const compactTimeoutOutput = await compactServiceOutput(result.output, compactionContext)
          return {
            ok: true,
            executionId,
            workflowId,
            status: 'failed',
            aborted: 'timeout',
            output: compactTimeoutOutput,
            blockOutputs: await compactServiceOutput(
              await pickRunBlockOutputs(selectedOutputs, workflowBlocks, result.logs),
              compactionContext
            ),
            error: { message: timeoutErrorMessage, code: 'TIMEOUT' },
            notices: collectRunNotices(result.logs),
            resolvedSecretTraceProvenance: result.executionState?.resolvedSecretTraceProvenance,
            hasResponseBlock: false,
            startedAt: result.metadata?.startTime,
            endedAt: result.metadata?.endTime,
            durationMs: result.metadata?.duration,
          }
        }

        const outputWithBase64 =
          includeFileBase64 && !rejectLargeInlineOutput
            ? ((await hydrateUserFilesWithBase64(result.output, {
                requestId,
                workspaceId,
                workflowId,
                executionId,
                largeValueExecutionIds: [executionId],
                largeValueKeys: result.metadata?.largeValueKeys ?? [],
                fileKeys: result.metadata?.fileKeys ?? [],
                allowLargeValueWorkflowScope: false,
                userId: actorUserId,
                principal,
                maxBytes: base64MaxBytes,
                preserveLargeValueMetadata: true,
              })) as NormalizedBlockOutput)
            : result.output

        const compactOutput = await compactServiceOutput(outputWithBase64, compactionContext)

        const status: ExecuteWorkflowServiceRun['status'] =
          result.status === 'paused'
            ? 'paused'
            : result.status === 'cancelled'
              ? 'cancelled'
              : result.success
                ? 'completed'
                : 'failed'
        const runError =
          status === 'failed' || (status === 'cancelled' && result.error)
            ? classifyExecutionError(result.error ? new Error(result.error) : undefined, result)
            : null

        return {
          ok: true,
          executionId,
          workflowId,
          status,
          aborted: null,
          output: compactOutput,
          blockOutputs: await compactServiceOutput(
            await pickRunBlockOutputs(selectedOutputs, workflowBlocks, result.logs),
            compactionContext
          ),
          error: runError,
          rerunFromBlockId: rerunStartOf(runError, workflowBlocks),
          notices: collectRunNotices(result.logs),
          resolvedSecretTraceProvenance: result.executionState?.resolvedSecretTraceProvenance,
          hasResponseBlock: workflowHasResponseBlock(result),
          startedAt: result.metadata?.startTime,
          endedAt: result.metadata?.endTime,
          durationMs: result.metadata?.duration,
          paused: runPauseOf(result, executionId),
        }
      } catch (error: unknown) {
        const errorMessage = getErrorMessage(error, 'Unknown error')
        const executionResult = hasExecutionResult(error) ? error.executionResult : undefined

        if (isRequestAborted() && !timeoutController.isTimedOut()) {
          reqLogger.info('Execution aborted after client disconnect')
          return {
            ok: true,
            executionId,
            workflowId,
            status: 'cancelled',
            aborted: 'client',
            output: undefined,
            error: { message: 'Client cancelled request', code: 'CANCELLED' },
            resolvedSecretTraceProvenance:
              executionResult?.executionState?.resolvedSecretTraceProvenance,
            hasResponseBlock: false,
          }
        }

        const tooLarge = responseTooLarge(error)
        if (tooLarge) return tooLarge

        logFailureOnce(reqLogger, `Execution failed: ${errorMessage}`, error, { executionId })

        let compactErrorOutput: NormalizedBlockOutput | undefined
        let compactErrorBlockOutputs: Record<string, unknown> | null = null
        if (executionResult && Object.hasOwn(executionResult, 'output')) {
          try {
            compactErrorOutput = await compactServiceOutput(
              executionResult.output,
              compactionContext
            )
            compactErrorBlockOutputs = await compactServiceOutput(
              await pickRunBlockOutputs(selectedOutputs, workflowBlocks, executionResult.logs),
              compactionContext
            )
          } catch (compactError) {
            const tooLarge = responseTooLarge(compactError)
            if (tooLarge) return tooLarge
            // A failed dry run still returns its side effects: its allowed writes were sent.
            if (!sideEffectPolicy) throw compactError
            reqLogger.warn('Failed to compact a failed dry run’s output; returning it without', {
              error: getErrorMessage(compactError),
            })
            compactErrorOutput = undefined
            compactErrorBlockOutputs = null
          }
        }

        const thrownError = classifyExecutionError(error, executionResult)
        return {
          ok: true,
          executionId,
          workflowId,
          status: 'failed',
          aborted: null,
          output: compactErrorOutput,
          blockOutputs: compactErrorBlockOutputs,
          error: thrownError,
          rerunFromBlockId: rerunStartOf(thrownError, workflowBlocks),
          notices: collectRunNotices(executionResult?.logs),
          resolvedSecretTraceProvenance:
            executionResult?.executionState?.resolvedSecretTraceProvenance,
          hasResponseBlock: false,
          startedAt: executionResult?.metadata?.startTime,
          endedAt: executionResult?.metadata?.endTime,
          durationMs: executionResult?.metadata?.duration,
        }
      } finally {
        abortSignal?.removeEventListener('abort', abortFromRequest)
        if (detachable) unregisterManualExecutionAborter(executionId, timeoutController.abort)
        timeoutController.cleanup()
        /**
         * The sync result is the run's receipt: callers read its log, state, and cost as
         * soon as it lands (a run-from-block names it as its source run). The core
         * finalizes those in the background, so hold the result until they are durable.
         */
        await loggingSession.waitForPostExecution()
      }
    }

    /**
     * A dry run's side effects on its result, whatever its status: a failed run's allowed writes
     * were sent all the same. A dry run never rejects a large inline response (refused above), so
     * its result is always a run that carries them. Compacted like the run's output; a summary
     * that cannot be compacted keeps every entry without its request.
     */
    const withSideEffects = async (
      result: UnstampedTerminalResult
    ): Promise<UnstampedTerminalResult> => {
      if (!sideEffectPolicy || !result.ok) return result
      const summary = sideEffectPolicy.summary()
      const overrides = sideEffectPolicy.overrides()
      try {
        return {
          ...result,
          sideEffects: await compactServiceOutput(summary, compactionContext),
          overrides,
        }
      } catch (error) {
        reqLogger.warn('Failed to compact dry-run side effects; returning them without requests', {
          error: getErrorMessage(error),
        })
        return {
          ...result,
          sideEffects: {
            ...summary,
            stubbed: summary.stubbed.map((entry) => ({ ...entry, request: null })),
          },
          overrides,
        }
      }
    }

    const pending = runSynchronousWorkflow()
      .then(withSideEffects)
      .then((result): ExecuteWorkflowServiceTerminalResult =>
        result.ok ? { ...result, executionTimeoutMs } : result
      )
    if (mode === 'sync-result-stream') {
      /** Keep the claim until the pending run can prove whether durable ownership exists. */
      executionIdClaimTransferred = true
      return {
        ok: true,
        executionId,
        pending: pending.finally(settleExecutionIdClaim),
        logged: loggingSession.whenLogStarted(),
        cancel: abortFromRequest,
        executionTimeoutMs,
      }
    }

    return await pending
  } catch (error) {
    reqLogger.error('Failed to start workflow execution', { error: toError(error).message })
    if (executionId) await releaseExecutionSlot(executionId)
    return failure({
      kind: 'infra',
      message: toError(error).message || 'Failed to start workflow execution',
      statusCode: 500,
    })
  } finally {
    if (!executionIdClaimTransferred) await settleExecutionIdClaim()
  }
}

/**
 * Resolves caller-facing `selectedOutputs` refs (`BlockName.path` or
 * `<uuid>.path`) to internal `<blockId>_<path>` ids — same normalization the
 * v1 streaming path applies.
 */
async function resolveOutputIds(
  selectedOutputs: string[] | undefined,
  blocks: Record<string, unknown>,
  publicAccess?: { edges: WorkflowState['edges'] }
): Promise<string[] | undefined> {
  return resolveOutputSelectors({
    selectedOutputs,
    currentBlocks: blocks as Record<string, BlockState>,
    publicAccess,
  })
}

const UUID_LENGTH = 36

function resolveOutputPath(value: unknown, path: string[]): unknown {
  let current: unknown = value
  for (const segment of path) {
    if (current == null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

type ChildOutputSelector = Required<ParsedOutputSelector>

function parseChildSelector(resolvedId: string): ChildOutputSelector | null {
  try {
    const parsed = parseInternalOutputSelector(resolvedId)
    return parsed.workflowId ? { ...parsed, workflowId: parsed.workflowId } : null
  } catch {
    return null
  }
}

function asTraceSpans(value: unknown): TraceSpan[] {
  return Array.isArray(value) ? value : []
}

/**
 * Walks child-workflow trace spans for the last output of the selected child block. Spans of
 * the selected child workflow are matched by block ID or normalized block name; spans of any
 * other nested workflow are searched only for a deeper workflow with the selected ID.
 */
function findChildSpanOutput(
  spans: TraceSpan[],
  selector: ChildOutputSelector,
  inSelectedWorkflow: boolean
): Record<string, unknown> | undefined {
  const selectedName = normalizeName(selector.blockId)
  let found: Record<string, unknown> | undefined
  for (const span of spans) {
    if (
      inSelectedWorkflow &&
      span.output !== undefined &&
      (span.blockId === selector.blockId || normalizeName(span.name) === selectedName)
    ) {
      found = span.output
    }
    const children = asTraceSpans(span.children)
    if (children.length === 0) continue
    const childScope = span.childWorkflowId
      ? span.childWorkflowId === selector.workflowId
      : inSelectedWorkflow
    const nested = findChildSpanOutput(children, selector, childScope)
    if (nested !== undefined) found = nested
  }
  return found
}

/**
 * Reads a child workflow block's output from the trace spans its workflow block carried back.
 * Custom blocks carry no child workflow ID or spans into the parent log, so their children are
 * never readable here.
 */
function findChildBlockOutput(
  logs: BlockLog[],
  selector: ChildOutputSelector
): Record<string, unknown> | undefined {
  let found: Record<string, unknown> | undefined
  for (const log of logs) {
    const spans = asTraceSpans(log.childTraceSpans ?? log.output?.childTraceSpans)
    if (spans.length === 0) continue
    const nested = findChildSpanOutput(
      spans,
      selector,
      log.output?.childWorkflowId === selector.workflowId
    )
    if (nested !== undefined) found = nested
  }
  return found
}

/**
 * Projects `selectedOutputs` onto a finished run's block logs, so a sync run
 * answers with the named blocks' outputs in the same response — no second call
 * to the run resource and no block-name→id translation for the caller.
 *
 * Keys are the caller's original selector strings. A selector whose block never
 * ran, resolved to no block, or whose path is absent is omitted — the same
 * missing-fields-are-omitted contract the streamed and finished-run selections
 * follow. The last log per block wins, so a block inside a loop reports its
 * final iteration's output. A child-workflow selector reads the child block's
 * output from the trace spans its workflow block returned, last invocation winning.
 */
export async function pickRunBlockOutputs(
  selectedOutputs: string[] | undefined,
  blocks: Record<string, unknown>,
  logs: BlockLog[] | undefined
): Promise<Record<string, unknown> | null> {
  if (!selectedOutputs || selectedOutputs.length === 0) return null

  const outputByBlockId = new Map<string, unknown>()
  for (const log of logs ?? []) {
    if (log.output !== undefined) outputByBlockId.set(log.blockId, log.output)
  }

  const resolved = (await resolveOutputIds(selectedOutputs, blocks)) ?? []
  const picked: Record<string, unknown> = {}
  for (let i = 0; i < selectedOutputs.length; i++) {
    const selector = selectedOutputs[i]
    const resolvedId = resolved[i]
    if (!selector || !resolvedId) continue

    const childSelector = parseChildSelector(resolvedId)
    if (childSelector) {
      const childOutput = findChildBlockOutput(logs ?? [], childSelector)
      const value =
        childOutput === undefined
          ? undefined
          : resolveOutputPath(childOutput, childSelector.path.split('.'))
      if (value !== undefined) picked[selector] = value
      continue
    }

    let blockId: string
    let path: string[]
    if (isValidUuid(resolvedId)) {
      blockId = resolvedId
      path = []
    } else if (
      resolvedId.charAt(UUID_LENGTH) === '_' &&
      isValidUuid(resolvedId.slice(0, UUID_LENGTH))
    ) {
      blockId = resolvedId.slice(0, UUID_LENGTH)
      path = resolvedId.slice(UUID_LENGTH + 1).split('.')
    } else {
      continue
    }

    if (!outputByBlockId.has(blockId)) continue
    const value =
      path.length === 0
        ? outputByBlockId.get(blockId)
        : resolveOutputPath(outputByBlockId.get(blockId), path)
    if (value !== undefined) picked[selector] = value
  }
  return picked
}
