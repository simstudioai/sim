import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { MAX_RETRY_RUNS, type RetryRunOutcome, type RetryRunReason } from '@/lib/api/contracts/logs'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import type { SavedRunChanges } from '@/lib/logs/execution/saved-run-changes'
import {
  savedInputShowsChanges,
  savedOutputShowsMasking,
} from '@/lib/logs/execution/saved-value-marks'
import { findFailedTraceBlock } from '@/lib/logs/execution/trace-spans/trace-spans'
import { defineAuthorizedWorkflowUseCase } from '@/lib/workflows/application/authorized-workflow-use-case'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { executeWorkflowService } from '@/lib/workflows/executor/execute-service'
import { runFailureMessage } from '@/lib/workflows/executor/failure-message'
import {
  findCorrelatedTriggerBlockId,
  isWorkspaceLogMaskingEnabled,
  listRetrySourceRuns,
  materializeRetrySourceData,
  type RetrySourceRun,
} from '@/lib/workflows/executor/retry-sources'
import {
  type DeployedWorkflowData,
  loadDeployedWorkflowState,
  NoActiveDeploymentError,
} from '@/lib/workflows/persistence/utils'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { type DAG, DAGBuilder } from '@/executor/dag/builder'
import type { SerializableExecutionState } from '@/executor/execution/types'
import {
  computeExecutionSets,
  findRerunStartBlockId,
  resolveContainerToSentinelStart,
  validateRunFromBlock,
} from '@/executor/utils/run-from-block'
import { stripCloneSuffixes } from '@/executor/utils/subflow-node-id-codec'
import { Serializer } from '@/serializer'
import { CORE_TRIGGER_TYPES, type CoreTriggerType, TEST_TRIGGER } from '@/stores/logs/filters/types'

const logger = createLogger('RetryWorkflowRuns')

export interface RetryWorkflowRunsInput {
  assertedWorkspaceId: string
  runIds: string[]
  /** `failed_step` restarts from the failed step where possible; `start` runs from the trigger. */
  from: 'failed_step' | 'start'
}

/** Why one part of a retry is impossible, as the caller is told. */
interface Refusal {
  reason: RetryRunReason
  message: string
}

/** A restart the saved run and the live deployment both allow. */
interface StepPlan {
  blockId: string
  blockName: string | null
  container: 'loop' | 'parallel' | null
  sourceSnapshot: SerializableExecutionState
}

/** The live deployment of one workflow, read once per request so every retry of it runs the same version. */
interface LiveDeployment {
  state: DeployedWorkflowData
  dag: DAG
}

const COULD_NOT_START_MESSAGE = "The retry couldn't start. Try again."

/**
 * The queue could not confirm it took the job. A job may exist under the run id it was
 * given, so the outcome keeps that id rather than inviting a second retry beside it.
 */
const ASYNC_ENQUEUE_AMBIGUOUS_CODE = 'ASYNC_ENQUEUE_AMBIGUOUS'

/** Triggers whose runs a retry from Logs cannot stand in for. */
const CHILD_RUN_TRIGGERS = new Set(['workflow', 'custom_block'])

function refusal(reason: RetryRunReason, message: string): Refusal {
  return { reason, message }
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecordLike(value) ? value : undefined
}

function isSavedExecutionState(value: unknown): value is SerializableExecutionState {
  return (
    isRecordLike(value) &&
    isRecordLike(value.blockStates) &&
    Array.isArray(value.executedBlocks) &&
    Array.isArray(value.blockLogs)
  )
}

function readExecutionState(data: Record<string, unknown>): SerializableExecutionState | undefined {
  return isSavedExecutionState(data.executionState) ? data.executionState : undefined
}

/**
 * What the log says masking or cutting changed. A log written before this was recorded
 * counts as changed throughout when the workspace masks logs now; otherwise its input,
 * and each block output, counts as changed when it shows a mark the log writer leaves.
 */
function readSavedRunChanges(
  data: Record<string, unknown>,
  legacyMasked: boolean
): SavedRunChanges | 'all' {
  const recorded = readRecord(data.savedRunChanges)
  if (recorded && typeof recorded.inputChanged === 'boolean') {
    const changedBlockIds = Array.isArray(recorded.changedBlockIds)
      ? recorded.changedBlockIds.filter((id): id is string => typeof id === 'string')
      : []
    return { inputChanged: recorded.inputChanged, changedBlockIds }
  }
  if (legacyMasked) return 'all'
  const blockStates = readExecutionState(data)?.blockStates ?? {}
  return {
    inputChanged: savedInputShowsChanges(data.workflowInput),
    changedBlockIds: Object.entries(blockStates)
      .filter(([, state]) => savedOutputShowsMasking(state.output))
      .map(([blockId]) => blockId),
  }
}

/**
 * The input to run again with, or why there is none. A log keeps no input key for a
 * run that had none, so a missing key means "no input" only on a log that finished
 * writing and was not cut down to fit.
 */
function readSavedInput(
  data: Record<string, unknown>,
  changes: SavedRunChanges | 'all'
): { input: unknown } | Refusal {
  const cutToFit = data.executionDataTruncated === true
  if (Object.hasOwn(data, 'workflowInput')) {
    const input = data.workflowInput
    if (isRecordLike(input) && input._truncated === true) {
      return refusal('no_saved_input', "The run's input was too large to save.")
    }
    if (changes === 'all' || changes.inputChanged) {
      return refusal(
        'input_changed',
        "The run's input was saved shortened or masked, so it can't be sent again. Start a new run instead."
      )
    }
    return { input }
  }
  if (!Object.hasOwn(data, 'finalOutput') || cutToFit) {
    return refusal('no_saved_input', "The run's input wasn't saved. Start a new run instead.")
  }
  return { input: undefined }
}

/** The step the run failed in: the block its error names, else its last unhandled failure. */
function findFailedBlockId(
  data: Record<string, unknown>,
  state: SerializableExecutionState | undefined
): string | undefined {
  const traced = findFailedTraceBlock(data.traceSpans, runFailureMessage(data))
  if (traced) return traced.blockId
  const failedLog = [...(state?.blockLogs ?? [])]
    .reverse()
    .find((log) => !log.success && !log.errorHandled)
  return failedLog?.blockId
}

function planFromFailedStep(
  data: Record<string, unknown>,
  changes: SavedRunChanges | 'all',
  deployment: LiveDeployment
): StepPlan | Refusal {
  const state = readExecutionState(data)
  const failedBlockId = findFailedBlockId(data, state)
  if (!failedBlockId) {
    return refusal('no_failed_step', "The run didn't record which step failed.")
  }
  if (!state || state.executedBlocks.length === 0) {
    return refusal('no_saved_state', "The run didn't save the results of its finished steps.")
  }

  const { blocks } = deployment.state
  const blockId = findRerunStartBlockId(failedBlockId, blocks)
  if (!blockId) {
    return refusal(
      'step_not_deployed',
      "The step that failed isn't in the deployed workflow anymore."
    )
  }
  const blockName = blocks[blockId]?.name ?? null
  const blockNames = new Map(Object.values(blocks).map((block) => [block.id, block.name] as const))
  const executed = new Set(state.executedBlocks)
  const validation = validateRunFromBlock(blockId, deployment.dag, executed, blockNames)
  if (!validation.valid) {
    const refused = validation.refusal
    if (refused?.kind === 'upstream_not_executed') {
      const upstream = blockNames.get(refused.upstreamBlockId) ?? 'An earlier step'
      return refusal(
        'earlier_step_not_saved',
        `${upstream} has no saved result from this run, so ${blockName ?? 'the failed step'} can't start without it.`
      )
    }
    return refusal(
      'step_not_deployed',
      "The step that failed can't be found in the deployed workflow."
    )
  }

  const { dirtySet, upstreamSet } = computeExecutionSets(deployment.dag, blockId)
  const missingEntry = findUnsavedEntryBlock(deployment.dag, blockId, upstreamSet, executed)
  if (missingEntry !== null) {
    const entry = (missingEntry && blockNames.get(missingEntry)) || 'a trigger'
    return refusal(
      'earlier_step_not_saved',
      `The deployed workflow now starts ${blockName ?? 'the failed step'} from ${entry}, which this run didn't use.`
    )
  }

  const reusesChangedOutput =
    changes === 'all'
      ? state.executedBlocks.some((id) => !runsAgain(id, blocks, dirtySet))
      : changes.changedBlockIds.some((id) => !runsAgain(id, blocks, dirtySet))
  if (reusesChangedOutput) {
    return refusal(
      'outputs_changed',
      "Results of finished steps were saved masked, so they can't be reused."
    )
  }

  const container = deployment.dag.loopConfigs.has(blockId)
    ? 'loop'
    : deployment.dag.parallelConfigs.has(blockId)
      ? 'parallel'
      : null
  return { blockId, blockName, container, sourceSnapshot: state }
}

/**
 * An entry block the restart would depend on without a saved output from this run, or null.
 *
 * Run-from-block checks the restart block's direct sources, but skips entry blocks, which
 * a run starts from rather than reaches. Against the graph the run executed that is safe;
 * against a later deployment it is not: a trigger added or swapped in since has no saved
 * output, so blocks reading it would see empty values. So every entry block feeding the
 * restart block directly must have run, and at least one entry block upstream of it must
 * have. Returns the offending entry's id, or `''` when no upstream entry block ran.
 */
function findUnsavedEntryBlock(
  dag: DAG,
  blockId: string,
  upstreamSet: ReadonlySet<string>,
  executed: ReadonlySet<string>
): string | null {
  const isEntry = (id: string) => {
    const node = dag.nodes.get(id)
    return node !== undefined && !node.metadata.isSentinel && node.incomingEdges.size === 0
  }
  const restartNodeId = resolveContainerToSentinelStart(blockId, dag) ?? blockId
  for (const sourceId of dag.nodes.get(restartNodeId)?.incomingEdges ?? []) {
    if (isEntry(sourceId) && !executed.has(sourceId)) return sourceId
  }
  const entries = [...upstreamSet].filter(isEntry)
  if (entries.length > 0 && !entries.some((id) => executed.has(id))) return ''
  return null
}

/** Whether a saved block is run again by the restart, so its saved output is never reused. */
function runsAgain(
  savedBlockId: string,
  blocks: DeployedWorkflowData['blocks'],
  dirtySet: ReadonlySet<string>
): boolean {
  const restartOf = findRerunStartBlockId(stripCloneSuffixes(savedBlockId), blocks)
  return restartOf !== undefined && dirtySet.has(restartOf)
}

/**
 * The trigger type to run again under. Webhook runs log their provider's name as
 * the trigger, so a value that is no core trigger type is a webhook.
 */
function resolveRetryTriggerType(
  trigger: string,
  correlation: Record<string, unknown> | undefined
): CoreTriggerType {
  const candidates = [correlation?.triggerType, trigger]
  for (const candidate of candidates) {
    const match = CORE_TRIGGER_TYPES.find((type) => type === candidate)
    if (match && match !== TEST_TRIGGER) return match
  }
  return 'webhook'
}

/**
 * The block the original run started from, when it can still be found in the live
 * deployment: the block a queued run recorded starting from (a retry records the one it
 * chose), else its webhook's or schedule's block, else the one entry block its saved
 * state executed, which a restarted run keeps from its source. Otherwise undefined, and
 * the run starts where a run of its trigger type would: the executor picks the start
 * block for that type.
 */
async function resolveTriggerBlockId(
  workflowId: string,
  correlation: Record<string, unknown> | undefined,
  state: SerializableExecutionState | undefined,
  deployment: LiveDeployment
): Promise<string | undefined> {
  const { blocks, edges } = deployment.state
  const isEntryBlock = (blockId: string | undefined): blockId is string =>
    blockId !== undefined &&
    Object.hasOwn(blocks, blockId) &&
    !edges.some((edge) => edge.target === blockId)

  const recorded =
    typeof correlation?.triggerBlockId === 'string' ? correlation.triggerBlockId : undefined
  if (isEntryBlock(recorded)) return recorded

  const correlated = await findCorrelatedTriggerBlockId(workflowId, {
    webhookId: typeof correlation?.webhookId === 'string' ? correlation.webhookId : undefined,
    scheduleId: typeof correlation?.scheduleId === 'string' ? correlation.scheduleId : undefined,
  })
  if (isEntryBlock(correlated)) return correlated

  const executedEntries = (state?.executedBlocks ?? []).filter(isEntryBlock)
  return executedEntries.length === 1 ? executedEntries[0] : undefined
}

/** Longest chain of restarts followed back to the run that received the input. */
const MAX_RESTART_CHAIN = 20

/**
 * The run whose saved input a retry of this run may send again: the run itself, or for a
 * restart from a failed step, the run it restarted from, followed back to one that
 * received its own input. A restart saves no input of its own worth sending, since the
 * restored trigger output, not its input, fed its blocks.
 */
async function loadInputSource(
  workspaceId: string,
  data: Record<string, unknown>
): Promise<{ data: Record<string, unknown> } | Refusal> {
  let current = data
  for (let hops = 0; hops <= MAX_RESTART_CHAIN; hops++) {
    const sourceRunId = readRecord(current.correlation)?.restartedFromRunId
    if (typeof sourceRunId !== 'string') return { data: current }
    const [source] = await listRetrySourceRuns(workspaceId, [sourceRunId])
    const sourceData = source?.workflowId
      ? await materializeRetrySourceData({ ...source, workflowId: source.workflowId }, workspaceId)
      : null
    if (!sourceData) break
    current = sourceData
  }
  return refusal(
    'no_saved_input',
    "The input of the run this one restarted from wasn't found. Start a new run instead."
  )
}

/** Reasons a run is not one Logs can retry at all, before its execution data is read. */
function refuseRun(run: RetrySourceRun): Refusal | undefined {
  if (run.status !== 'failed') {
    return refusal('not_failed', 'Only failed runs can be retried.')
  }
  if (run.trigger === TEST_TRIGGER) {
    return refusal('test_run', "Test runs can't be retried.")
  }
  if (CHILD_RUN_TRIGGERS.has(run.trigger)) {
    return refusal(
      'child_run',
      "Another workflow started this run. Retry that workflow's run instead."
    )
  }
  if (!run.deploymentVersionId) {
    return refusal(
      'draft_run',
      "This run didn't use a deployed version. Run it again from the editor."
    )
  }
  return undefined
}

export const retryWorkflowRuns = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.retryRuns,
  resolveContext: ({ input }: { input: RetryWorkflowRunsInput }) =>
    resolveActiveWorkspaceApplicationContext(input.assertedWorkspaceId),
  async execute({ principal, context, input }): Promise<{ runs: RetryRunOutcome[] }> {
    const runIds = [...new Set(input.runIds)]
    if (runIds.length === 0 || runIds.length > MAX_RETRY_RUNS) {
      throw new OrchestrationError(
        'validation',
        `Retry between 1 and ${MAX_RETRY_RUNS} runs at a time`
      )
    }

    const { workspaceId } = context
    const requestId = generateRequestId()
    const sources = new Map(
      (await listRetrySourceRuns(workspaceId, runIds)).map((run) => [run.executionId, run])
    )
    const deployments = new Map<string, LiveDeployment | null>()
    let legacyMasked: boolean | undefined

    const loadDeployment = async (workflowId: string) => {
      if (deployments.has(workflowId)) return deployments.get(workflowId) ?? null
      let deployment: LiveDeployment | null = null
      try {
        const state = await loadDeployedWorkflowState(workflowId, workspaceId)
        const serialized = new Serializer().serializeWorkflow(
          state.blocks,
          state.edges,
          state.loops,
          state.parallels
        )
        deployment = { state, dag: new DAGBuilder().build(serialized, { includeAllBlocks: true }) }
      } catch (error) {
        if (!(error instanceof NoActiveDeploymentError)) throw error
      }
      deployments.set(workflowId, deployment)
      return deployment
    }

    const retryOne = async (runId: string): Promise<RetryRunOutcome> => {
      const notRetried = ({ reason, message }: Refusal): RetryRunOutcome => ({
        runId,
        status: 'not_retried',
        reason,
        message,
      })

      const run = sources.get(runId)
      if (!run?.workflowId) return notRetried(refusal('not_found', 'Run not found.'))
      const refused = refuseRun(run)
      if (refused) return notRetried(refused)

      const data = await materializeRetrySourceData(
        { ...run, workflowId: run.workflowId },
        workspaceId
      )
      if (!data) return notRetried(refusal('no_saved_state', "The run's details weren't saved."))
      const correlation = readRecord(data.correlation)
      if (correlation?.source === 'workflow_group') {
        return notRetried(
          refusal('table_run', 'A table started this run. Run it again from the table.')
        )
      }

      const deployment = await loadDeployment(run.workflowId)
      if (!deployment) {
        return notRetried(refusal('not_deployed', "The workflow isn't deployed anymore."))
      }

      const changesOf = async (runData: Record<string, unknown>) => {
        if (!readRecord(runData.savedRunChanges) && legacyMasked === undefined) {
          legacyMasked = await isWorkspaceLogMaskingEnabled(workspaceId)
        }
        return readSavedRunChanges(runData, legacyMasked === true)
      }
      const changes = await changesOf(data)
      const inputSource = await loadInputSource(workspaceId, data)
      const savedInput =
        'reason' in inputSource
          ? inputSource
          : readSavedInput(inputSource.data, await changesOf(inputSource.data))
      const step =
        input.from === 'failed_step' ? planFromFailedStep(data, changes, deployment) : null

      if (step && 'reason' in step) {
        return 'reason' in savedInput
          ? notRetried(savedInput)
          : { runId, status: 'needs_start', reason: step.reason, message: step.message }
      }
      if (!step && 'reason' in savedInput) return notRetried(savedInput)

      const state = readExecutionState(data)
      const triggerBlockId = await resolveTriggerBlockId(
        run.workflowId,
        correlation,
        state,
        deployment
      )
      const started = await executeWorkflowService({
        workflowId: run.workflowId,
        principal,
        userId: principal.userId,
        input: 'reason' in savedInput ? undefined : savedInput.input,
        triggerType: resolveRetryTriggerType(run.trigger, correlation),
        requestId,
        useAuthenticatedUserAsActor: true,
        deploymentVersionId: deployment.state.deploymentVersionId,
        rateLimitCounter: 'async',
        mode: 'async',
        ...(triggerBlockId ? { triggerBlockId } : {}),
        ...(step
          ? {
              runFromBlock: {
                startBlockId: step.blockId,
                sourceSnapshot: step.sourceSnapshot,
                sourceExecutionId: runId,
              },
            }
          : {}),
      })

      if (!started.ok && started.failure.code === ASYNC_ENQUEUE_AMBIGUOUS_CODE) {
        const newRunId = started.failure.executionId
        if (newRunId) {
          return {
            runId,
            status: 'unconfirmed',
            newRunId,
            message: `The retry may already be running as run ${newRunId}. Check Logs for it before retrying again.`,
          }
        }
      }
      if (!started.ok) {
        const { kind, message } = started.failure
        return notRetried(
          refusal('could_not_start', kind === 'infra' ? COULD_NOT_START_MESSAGE : message)
        )
      }
      if (!('queued' in started)) {
        throw new Error('A queued retry returned a result other than its queue receipt')
      }
      return {
        runId,
        status: 'started',
        newRunId: started.executionId,
        from: step
          ? {
              kind: 'failed_step',
              blockId: step.blockId,
              blockName: step.blockName,
              container: step.container,
            }
          : { kind: 'start' },
      }
    }

    const runs: RetryRunOutcome[] = []
    for (const runId of runIds) {
      try {
        runs.push(await retryOne(runId))
      } catch (error) {
        logger.error('Retry of a failed run could not start', {
          runId,
          workspaceId,
          error: toError(error).message,
        })
        runs.push({
          runId,
          status: 'not_retried',
          reason: 'could_not_start',
          message: COULD_NOT_START_MESSAGE,
        })
      }
    }

    logger.info('Retried failed runs', {
      workspaceId,
      requested: runIds.length,
      started: runs.filter((run) => run.status === 'started').length,
    })
    return { runs }
  },
})
