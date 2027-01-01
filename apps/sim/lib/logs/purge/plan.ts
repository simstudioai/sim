import { db } from '@sim/db'
import {
  agentMemoryTurn,
  asyncJobs,
  executionLargeValues,
  jobExecutionLogs,
  pausedExecutions,
  resumeQueue,
  tableRowExecutions,
  userTableDefinitions,
  workflow,
  workflowExecutionLogs,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import {
  and,
  type AnyColumn,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { JOB_RUN_ID_FIELDS, jobNamesRuns } from '@/lib/core/async-jobs/run-references'
import { JOB_STATUS, TERMINAL_JOB_STATUSES } from '@/lib/core/async-jobs/types'
import { getMaxExecutionTimeout } from '@/lib/core/execution-limits'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { LIVE_PAUSED_REFERENCE_STATUSES } from '@/lib/execution/payloads/large-value-metadata'
import { isTerminalWorkflowExecutionStatus } from '@/lib/logs/types'
import { findPurgedExecutions } from '@/lib/workflows/executor/execution-id-claim'

/** Most custom block runs one request follows; past it the caller purges fewer runs at a time. */
const MAX_CUSTOM_BLOCK_RUNS = 500

/** How long after its log says it ended a run may still be saving its output and closing its stream. */
const ENDED_RUN_SETTLE_MS = 60 * 1000

/** The same for a cancelled run, whose executor must first notice. */
const CANCELLED_RUN_SETTLE_MS = 5 * 60 * 1000

/** Clocks differ between the servers that time a run and the runs it starts. */
const CLOCK_SKEW_MS = 60 * 1000

/** How long after a run ends its background job may be recorded as finished. */
const JOB_FINISH_WINDOW_MS = 24 * 60 * 60 * 1000

const REFUSALS = {
  paused: 'This run is paused. Resume or cancel it before purging its log.',
  active: 'This run is still in progress. Wait for it to finish or cancel it, then purge its log.',
  settling:
    'This run ended moments ago and may still be saving its log. Try again in a few minutes.',
} as const

const CHILD_REFUSAL =
  'A custom block run that this run started is still in progress or ended moments ago. Try again in a few minutes.'

/** A run whose content is to be deleted. */
export interface PurgeTarget {
  runId: string
  /**
   * Where the run is logged. An `unlogged` run has lost its log to retention, and left stored values,
   * files, agent working state, reports on table cells or the record of a pause behind.
   */
  kind: 'workflow' | 'job' | 'unlogged'
  workspaceId: string
  /** Finished background jobs that carried the run, which repeat its input and output. */
  jobIds: string[]
  /** Files an `unlogged` run left, which no log lists. */
  fileKeys: string[]
  /** Workflows whose agents kept working state of an `unlogged` run, which no log names. */
  workflowIds: string[]
  /**
   * The workflow the run paused in and the ids it was resumed under, one entry for each. A resume logs
   * under the run's own id, but it streams, and stores values too large for its stream, under its own.
   */
  pauses: { workflowId: string; resumedAs: string | null }[]
}

/** Every id the content of `target` is stored under: its own and those of its resumes. */
export const contentIdsOf = ({ runId, pauses }: PurgeTarget): string[] => [
  ...new Set([runId, ...pauses.flatMap(({ resumedAs }) => resumedAs ?? [])]),
]

interface LoadedRun extends Pick<PurgeTarget, 'runId' | 'kind' | 'workspaceId'> {
  fileKeys?: string[]
  workflowIds?: string[]
  /** Null for an unlogged run, whose times are the widest that fit what it left. */
  status: string | null
  startedAt: Date
  endedAt: Date | null
}

/**
 * One requested run, with the custom block runs it started, directly or through each other. It has no
 * targets when the id only names a resume.
 */
export interface PurgeTree {
  targets: PurgeTarget[]
  /** Why nothing in the tree may be purged now, or null when all of it may. */
  refusal: string | null
}

const workflowRunColumns = {
  runId: workflowExecutionLogs.executionId,
  workspaceId: workflowExecutionLogs.workspaceId,
  status: workflowExecutionLogs.status,
  startedAt: workflowExecutionLogs.startedAt,
  endedAt: workflowExecutionLogs.endedAt,
}

/** Excludes what a resume stored. It goes with the run it resumed, which may still have its log. */
const notStoredByResume = (executionId: AnyColumn | SQL) =>
  notExists(
    db
      .select({ one: sql`1` })
      .from(resumeQueue)
      .where(eq(resumeQueue.newExecutionId, executionId))
  )

/** The run that `key`, the key of an execution file, names. Older keys have no `execution/` first. */
export const runIdIn = (key: AnyColumn) =>
  sql<string>`split_part(${key}, '/', CASE WHEN ${key} LIKE 'execution/%' THEN 4 ELSE 3 END)`

const fileRunId = runIdIn(workspaceFiles.key)

/**
 * The runs among `runIds`, none of which has a log, that still have something in the workspace. For
 * those in `purgedIds` that is a value the purge kept, not the records of the values it deleted or of
 * the agent turns it cleared.
 */
async function loadUnloggedRuns(
  workspaceId: string,
  runIds: string[],
  purgedIds: string[]
): Promise<LoadedRun[]> {
  if (runIds.length === 0) return []
  const [stored, pauses, turns, cells, files] = await Promise.all([
    db
      .select({
        runId: executionLargeValues.ownerExecutionId,
        first: sql`min(${executionLargeValues.createdAt})`.mapWith(executionLargeValues.createdAt),
        last: sql`max(${executionLargeValues.createdAt})`.mapWith(executionLargeValues.createdAt),
      })
      .from(executionLargeValues)
      .where(
        and(
          inArray(executionLargeValues.ownerExecutionId, runIds),
          eq(executionLargeValues.workspaceId, workspaceId),
          or(
            isNull(executionLargeValues.deletedAt),
            notInArray(executionLargeValues.ownerExecutionId, purgedIds)
          ),
          notStoredByResume(executionLargeValues.ownerExecutionId)
        )
      )
      .groupBy(executionLargeValues.ownerExecutionId),
    db
      .select({
        runId: pausedExecutions.executionId,
        first: pausedExecutions.pausedAt,
        last: pausedExecutions.updatedAt,
      })
      .from(pausedExecutions)
      .innerJoin(workflow, eq(workflow.id, pausedExecutions.workflowId))
      .where(
        and(inArray(pausedExecutions.executionId, runIds), eq(workflow.workspaceId, workspaceId))
      ),
    /** Retention never removes these. No index covers the run, so the workspace's workflows narrow it. */
    db
      .select({
        runId: agentMemoryTurn.executionId,
        workflowId: agentMemoryTurn.workflowId,
        first: agentMemoryTurn.createdAt,
        last: agentMemoryTurn.updatedAt,
      })
      .from(agentMemoryTurn)
      .innerJoin(workflow, eq(workflow.id, agentMemoryTurn.workflowId))
      .where(
        and(
          eq(workflow.workspaceId, workspaceId),
          inArray(agentMemoryTurn.executionId, runIds),
          or(
            isNotNull(agentMemoryTurn.encryptedState),
            notInArray(agentMemoryTurn.executionId, purgedIds)
          )
        )
      ),
    db
      .select({
        runId: sql<string>`${tableRowExecutions.executionId}`,
        first: tableRowExecutions.updatedAt,
        last: tableRowExecutions.updatedAt,
      })
      .from(tableRowExecutions)
      .innerJoin(userTableDefinitions, eq(userTableDefinitions.id, tableRowExecutions.tableId))
      .where(
        and(
          inArray(tableRowExecutions.executionId, runIds),
          eq(userTableDefinitions.workspaceId, workspaceId),
          or(
            isNotNull(tableRowExecutions.error),
            sql`${tableRowExecutions.blockErrors} <> '{}'::jsonb`,
            isNotNull(tableRowExecutions.enrichmentDetails)
          )
        )
      ),
    /** Retention can expire a run and leave its files, whose records then stay too. */
    db
      .select({
        runId: fileRunId,
        fileKey: workspaceFiles.key,
        first: workspaceFiles.uploadedAt,
        last: workspaceFiles.uploadedAt,
      })
      .from(workspaceFiles)
      .where(
        and(
          eq(workspaceFiles.workspaceId, workspaceId),
          eq(workspaceFiles.context, 'execution'),
          isNull(workspaceFiles.deletedAt),
          inArray(fileRunId, runIds),
          notStoredByResume(fileRunId)
        )
      ),
  ])
  const traces = new Map<
    string,
    { first: Date; last: Date; fileKey?: string; workflowId?: string }[]
  >()
  for (const { runId, ...trace } of [...stored, ...pauses, ...turns, ...cells, ...files])
    traces.set(runId, [...(traces.get(runId) ?? []), trace])
  const longestRunMs = getMaxExecutionTimeout()
  return [...traces].map(([runId, left]) => ({
    runId,
    kind: 'unlogged',
    workspaceId,
    fileKeys: left.flatMap(({ fileKey }) => fileKey ?? []),
    workflowIds: left.flatMap(({ workflowId }) => workflowId ?? []),
    status: null,
    startedAt: new Date(Math.min(...left.map(({ first }) => first.getTime())) - longestRunMs),
    endedAt: new Date(Math.max(...left.map(({ last }) => last.getTime())) + longestRunMs),
  }))
}

/** The requested ids that a run of the workspace was resumed under, each with the id of that run. */
async function loadResumedRuns(
  workspaceId: string,
  runIds: string[]
): Promise<Map<string, string>> {
  if (runIds.length === 0) return new Map()
  const resumes = await db
    .select({ resumedAs: resumeQueue.newExecutionId, runId: pausedExecutions.executionId })
    .from(resumeQueue)
    .innerJoin(pausedExecutions, eq(pausedExecutions.id, resumeQueue.pausedExecutionId))
    .innerJoin(workflow, eq(workflow.id, pausedExecutions.workflowId))
    .where(and(inArray(resumeQueue.newExecutionId, runIds), eq(workflow.workspaceId, workspaceId)))
  return new Map(resumes.map(({ resumedAs, runId }) => [resumedAs, runId]))
}

async function loadRequestedRuns(workspaceId: string, runIds: string[]): Promise<LoadedRun[]> {
  const [workflowRuns, jobRuns, purgedIds] = await Promise.all([
    db
      .select(workflowRunColumns)
      .from(workflowExecutionLogs)
      .where(inArray(workflowExecutionLogs.executionId, runIds)),
    db
      .select({
        runId: jobExecutionLogs.executionId,
        workspaceId: jobExecutionLogs.workspaceId,
        status: jobExecutionLogs.status,
        startedAt: jobExecutionLogs.startedAt,
        endedAt: jobExecutionLogs.endedAt,
      })
      .from(jobExecutionLogs)
      .where(inArray(jobExecutionLogs.executionId, runIds)),
    findPurgedExecutions(runIds),
  ])
  const logged = new Set([...workflowRuns, ...jobRuns].map((run) => run.runId))
  const unlogged = await loadUnloggedRuns(
    workspaceId,
    runIds.filter((runId) => !logged.has(runId)),
    purgedIds
  )
  return [
    ...workflowRuns.map((run) => ({ ...run, kind: 'workflow' as const })),
    ...jobRuns.map((run) => ({ ...run, kind: 'job' as const })),
    ...unlogged,
  ].filter((run) => run.workspaceId === workspaceId)
}

/** When `runs` ran, with overlapping spans joined so that no stretch of time is searched twice. */
function joinSpans(runs: readonly LoadedRun[]): { from: number; until: number }[] {
  const spans: { from: number; until: number }[] = []
  for (const run of [...runs].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())) {
    const from = run.startedAt.getTime() - CLOCK_SKEW_MS
    const until = (run.endedAt?.getTime() ?? Date.now()) + CLOCK_SKEW_MS
    const previous = spans.at(-1)
    if (previous && from <= previous.until) previous.until = Math.max(previous.until, until)
    else spans.push({ from, until })
  }
  return spans
}

/**
 * The runs that `invokers` started through custom blocks. Such a run has its own log, in the workspace
 * that publishes the block, and the server records its invoker on it at start. An ordinary child
 * workflow runs under its parent's run id and has no log of its own. No index covers the invoker, so
 * only runs that started while an invoker ran are searched.
 */
async function loadCustomBlockRuns(
  organizationId: string,
  invokers: readonly LoadedRun[],
  limit: number
): Promise<(LoadedRun & { invokerId: string })[]> {
  const invokerId = sql<string>`${workflowExecutionLogs.executionData} -> 'correlation' ->> 'executionId'`
  const timestamp = (time: number) => sql`${new Date(time).toISOString()}::timestamp`
  const spans = joinSpans(invokers).map(
    ({ from, until }) => sql`(${timestamp(from)}, ${timestamp(until)})`
  )
  const rows = await db
    .select({ ...workflowRunColumns, invokerId })
    .from(workflowExecutionLogs)
    .innerJoin(
      sql`(VALUES ${sql.join(spans, sql`, `)}) AS span (started_from, started_until)`,
      sql`${workflowExecutionLogs.startedAt} BETWEEN span.started_from AND span.started_until`
    )
    .where(
      and(
        inArray(
          workflowExecutionLogs.workspaceId,
          db
            .select({ id: workspace.id })
            .from(workspace)
            .where(eq(workspace.organizationId, organizationId))
        ),
        eq(workflowExecutionLogs.trigger, 'custom_block'),
        sql`${workflowExecutionLogs.executionData} -> 'correlation' ->> 'source' = 'custom_block'`,
        inArray(
          invokerId,
          invokers.map((run) => run.runId)
        )
      )
    )
    .limit(limit)
  return rows.map((row) => ({ ...row, kind: 'workflow' as const }))
}

/** Whether a run with this log status has still to finish. */
export const isRunInProgress = (kind: PurgeTarget['kind'], status: string | null): boolean =>
  kind === 'job'
    ? status === 'queued' || status === 'running'
    : status !== null && !isTerminalWorkflowExecutionStatus(status)

/** Those of `runIds` that wait at a pause and can be resumed. */
export const livePausesOf = (runIds: readonly string[]) =>
  and(
    inArray(pausedExecutions.executionId, [...runIds]),
    inArray(pausedExecutions.status, LIVE_PAUSED_REFERENCE_STATUSES)
  )

/** The ids a job names, as an array with a null for each place that holds none. */
const jobRunIds = sql<
  (string | null)[]
>`jsonb_build_array(${sql.join([...JOB_RUN_ID_FIELDS], sql`, `)})`

/** Why each run cannot be purged now; a run that can has no entry. */
async function loadRefusals(runs: readonly LoadedRun[]): Promise<Map<string, string>> {
  if (runs.length === 0) return new Map()
  const runIds = runs.map((run) => run.runId)
  const [pausedRuns, jobs] = await Promise.all([
    db
      .select({ runId: pausedExecutions.executionId })
      .from(pausedExecutions)
      .where(livePausesOf(runIds)),
    /** A background job stores the run's output after the log says the run ended. */
    db
      .select({ runIds: jobRunIds })
      .from(asyncJobs)
      .where(
        and(
          inArray(asyncJobs.status, [JOB_STATUS.PENDING, JOB_STATUS.PROCESSING]),
          jobNamesRuns(runIds)
        )
      ),
  ])
  const paused = new Set(pausedRuns.map((row) => row.runId))
  const unsettledJobs = new Set(jobs.flatMap((job) => job.runIds))

  const refusals = new Map<string, string>()
  for (const run of runs) {
    const settleMs = run.status === 'cancelled' ? CANCELLED_RUN_SETTLE_MS : ENDED_RUN_SETTLE_MS
    const endedJustNow =
      run.status !== null && (run.endedAt ?? run.startedAt).getTime() > Date.now() - settleMs
    if (paused.has(run.runId)) refusals.set(run.runId, REFUSALS.paused)
    else if (isRunInProgress(run.kind, run.status)) refusals.set(run.runId, REFUSALS.active)
    else if (endedJustNow || unsettledJobs.has(run.runId))
      refusals.set(run.runId, REFUSALS.settling)
  }
  return refusals
}

/**
 * The finished background jobs of each run. No index covers the runs a job names, so one query reads
 * the jobs that finished around these runs once. A job still working when {@link loadRefusals} looked
 * has its run refused, so read this after it and no job of a run being purged is missed.
 */
async function loadFinishedJobs(runs: readonly LoadedRun[]): Promise<Map<string, string[]>> {
  const jobsByRun = new Map<string, string[]>()
  if (runs.length === 0) return jobsByRun
  const started = runs.map((run) => run.startedAt.getTime())
  const ended = runs.map((run) => run.endedAt?.getTime() ?? Date.now())
  const jobs = await db
    .select({ id: asyncJobs.id, runIds: jobRunIds })
    .from(asyncJobs)
    .where(
      and(
        inArray(asyncJobs.status, TERMINAL_JOB_STATUSES),
        gte(asyncJobs.completedAt, new Date(Math.min(...started))),
        lte(asyncJobs.completedAt, new Date(Math.max(...ended) + JOB_FINISH_WINDOW_MS)),
        jobNamesRuns(runs.map((run) => run.runId))
      )
    )
  for (const { id, runIds } of jobs)
    for (const runId of new Set(runIds))
      if (runId) jobsByRun.set(runId, [...(jobsByRun.get(runId) ?? []), id])
  return jobsByRun
}

async function loadPauses(runIds: readonly string[]): Promise<Map<string, PurgeTarget['pauses']>> {
  const rows = await db
    .selectDistinct({
      runId: pausedExecutions.executionId,
      workflowId: pausedExecutions.workflowId,
      resumedAs: resumeQueue.newExecutionId,
    })
    .from(pausedExecutions)
    .leftJoin(resumeQueue, eq(resumeQueue.pausedExecutionId, pausedExecutions.id))
    .where(inArray(pausedExecutions.executionId, [...runIds]))
  const pauses = new Map<string, PurgeTarget['pauses']>()
  for (const { runId, ...pause } of rows) pauses.set(runId, [...(pauses.get(runId) ?? []), pause])
  return pauses
}

/**
 * Finds what purging `runIds` deletes and which of them must wait. A requested run that is missing
 * from the answer has no log in the workspace, and left nothing recorded there.
 */
export async function planRunPurge({
  workspaceId,
  organizationId,
  runIds,
}: {
  workspaceId: string
  organizationId: string
  runIds: string[]
}): Promise<Map<string, PurgeTree>> {
  const requested = await loadRequestedRuns(workspaceId, runIds)
  const runs = new Map(requested.map((run) => [run.runId, run]))
  const startedBy = new Map<string, string[]>()

  let customBlockRuns = 0
  let invokers = requested.filter((run) => run.kind !== 'job')
  while (invokers.length > 0) {
    const remaining = MAX_CUSTOM_BLOCK_RUNS - customBlockRuns
    const started = await loadCustomBlockRuns(organizationId, invokers, remaining + 1)
    if (started.length > remaining)
      throw new OrchestrationError(
        'payload_too_large',
        `These runs started more than ${MAX_CUSTOM_BLOCK_RUNS} custom block runs. Purge fewer runs at a time, or purge the custom block runs first.`
      )
    customBlockRuns += started.length
    invokers = []
    for (const { invokerId, ...run } of started) {
      startedBy.set(invokerId, [...(startedBy.get(invokerId) ?? []), run.runId])
      if (runs.has(run.runId)) continue
      runs.set(run.runId, run)
      invokers.push(run)
    }
  }

  const refusals = await loadRefusals([...runs.values()])
  const [jobIds, pauses] = await Promise.all([
    loadFinishedJobs([...runs.values()].filter((run) => !refusals.has(run.runId))),
    loadPauses([...runs.keys()]),
  ])
  const targets = new Map(
    [...runs.values()].map((run): [string, PurgeTarget] => [
      run.runId,
      {
        runId: run.runId,
        kind: run.kind,
        workspaceId: run.workspaceId,
        fileKeys: run.fileKeys ?? [],
        workflowIds: run.workflowIds ?? [],
        jobIds: jobIds.get(run.runId) ?? [],
        pauses: pauses.get(run.runId) ?? [],
      },
    ])
  )
  const resumed = await loadResumedRuns(
    workspaceId,
    runIds.filter((runId) => !runs.has(runId))
  )
  const trees = new Map(
    requested.map(({ runId }): [string, PurgeTree] => {
      const members = new Set([runId])
      for (const member of members)
        for (const child of startedBy.get(member) ?? []) members.add(child)
      const childRefused = [...members].some((member) => refusals.has(member))
      return [
        runId,
        {
          targets: [...members].flatMap((member) => targets.get(member) ?? []),
          refusal: refusals.get(runId) ?? (childRefused ? CHILD_REFUSAL : null),
        },
      ]
    })
  )
  for (const [resumedAs, runId] of resumed)
    trees.set(resumedAs, {
      targets: [],
      refusal: `This ID belongs to a resume of run ${runId}, which holds the log. Purge that run instead.`,
    })
  return trees
}
