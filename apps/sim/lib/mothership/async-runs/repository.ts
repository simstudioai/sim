import { isDeepStrictEqual } from 'node:util'
import { SpanKind, trace } from '@opentelemetry/api'
import { db } from '@sim/db'
import {
  type CopilotAsyncToolStatus,
  type CopilotRunStatus,
  type CopilotToolPermissionDecision,
  copilotAsyncToolCalls,
  copilotChats,
  copilotOrganizationRequestStops,
  copilotRequestStops,
  copilotRuns,
  user,
  workflowExecutionLogs,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { filterUndefined, toRecordOrNull } from '@sim/utils/object'
import { sanitizeValueForJsonb } from '@sim/utils/string'
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  not,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { type ResourceOwner, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import type { SessionProcessIdentity } from '@/lib/execution/remote-sandbox/session-process'
import { AsyncToolCallOwnershipError } from '@/lib/mothership/async-runs/errors'
import { executableToolPermission } from '@/lib/mothership/async-runs/executable-tool-permission'
import {
  DEADLINE_SIM_TOOL_MESSAGE,
  EXHAUSTED_SIM_TOOL_MESSAGE,
  INTERRUPTED_SIM_TOOL_MESSAGE,
  SIM_TOOL_EXECUTION_LEASE_SECONDS,
  SIM_TOOL_EXECUTION_MAX_ATTEMPTS,
  SIM_TOOL_MIN_START_BUDGET_MS,
  SimToolExecutionLeaseLostError,
  type SimToolExecutionOwner,
} from '@/lib/mothership/async-runs/execution-lease'
import {
  ASYNC_TOOL_STATUS,
  type AsyncCompletionData,
  type AsyncTerminalStatus,
  DESKTOP_TOOL_CLAIM_OWNER,
  EXECUTABLE_TOOL_PERMISSION_DECISIONS,
  isAwaitingToolPermission,
  isExecutableToolPermissionDecision,
  SIM_TOOL_EXECUTION_VERSION,
  SUPPORTED_SIM_TOOL_EXECUTION_VERSIONS,
  supportsSimToolExecution,
} from '@/lib/mothership/async-runs/lifecycle'
import { TOOL_WATCHDOG_RESUME_GRACE_MS } from '@/lib/mothership/constants'
import {
  traceMothershipQuery,
  traceMothershipTransaction,
} from '@/lib/mothership/observability/database'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import {
  isDurableStreamRun,
  parseRecordedSecretAuthority,
} from '@/lib/mothership/request/lifecycle/durable-run'
import type { BillingAdmission } from '@/lib/mothership/request/lifecycle/recovery-config'
import { markSpanForError } from '@/lib/mothership/request/otel'
import { sealClientToolSettlement } from '@/lib/mothership/request/tools/client-completion-seal.server'
import {
  DEFAULT_SECRET_MOUNT_POLICY,
  NO_SECRET_AUTHORITY,
  type TurnSecretAuthority,
} from '@/lib/mothership/secret-mount-policy'
import {
  isWorkflowToolName,
  WORKFLOW_TOOL_NAMES,
} from '@/lib/mothership/tools/client-executed-tools'
import {
  type DesktopToolClaimOwner,
  isDesktopToolCall,
  STOPPED_BEFORE_START_MESSAGE,
  STOPPED_WHILE_RUNNING_MESSAGE,
} from '@/lib/mothership/tools/desktop-tools'
import { chatSandboxSessionKey } from '@/lib/mothership/tools/sandbox-session-key'

const logger = createLogger('CopilotAsyncRunsRepo')
const WORKFLOW_EXECUTION_CLAIM_PREFIX = 'workflow:'
export const TERMINAL_RUN_STATUSES: CopilotRunStatus[] = ['complete', 'error', 'cancelled']
// Resolve the tracer lazily per-call to avoid capturing the NoOp tracer
// before NodeSDK installs the global TracerProvider (Next.js 16/Turbopack
// can evaluate modules before instrumentation-node.ts finishes).
const getAsyncRunsTracer = () => trace.getTracer('sim-copilot-async-runs', '1.0.0')

/**
 * Wrap an async DB op in a client-kind span with canonical `db.*` attrs.
 * Cancellation is routed through `markSpanForError` so aborts record the
 * exception event but don't paint spans red.
 *
 * Every caller writes `return await withDbSpan(...)`. The `await` is
 * load-bearing, not redundant: Next 16.3.0's Turbopack optimizer models a bare
 * `return <asyncCall>()` tail call as returning the promise object, then
 * propagates that always-truthy fact through the caller's `await`. It deleted
 * the entire insert path from `upsertAsyncToolCall` in the shipped bundle
 * because `if (existing) return existing` looked always-taken.
 */
async function withDbSpan<T>(
  name: string,
  op: string,
  table: string,
  attrs: Record<string, string | number | boolean | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  return getAsyncRunsTracer().startActiveSpan(
    name,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [TraceAttr.DbSystem]: 'postgresql',
        [TraceAttr.DbOperation]: op,
        [TraceAttr.DbSqlTable]: table,
        ...filterUndefined(attrs),
      },
    },
    async (span) => {
      try {
        return await fn()
      } catch (error) {
        markSpanForError(span, error)
        throw error
      } finally {
        span.end()
      }
    }
  )
}

export interface CreateRunSegmentInput {
  id?: string
  executionId: string
  parentRunId?: string | null
  chatId: string
  userId: string
  workflowId?: string | null
  workspaceId?: string | null
  organizationId?: string | null
  streamId: string
  agent?: string | null
  model?: string | null
  provider?: string | null
  requestContext?: Record<string, unknown>
  status?: CopilotRunStatus
  /** The desktop whose background executor runs this turn's desktop tools. */
  desktopDeviceId?: string | null
}

type RunAdmissionTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** Serializes account suspension, Stop and admission, even before a run row exists. */
export async function withRunAdmissionLock<T>(
  userId: string,
  streamId: string,
  action: (tx: RunAdmissionTransaction) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`)
    /** Lock the account before any chat/run writes; suspension updates it before scanning runs. */
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('share')
    const key = JSON.stringify(['copilot-run-admission', userId, streamId])
    await acquireAdvisoryXactLock(tx, 'copilot_run_admission', key)
    return action(tx)
  })
}

/** Stop is durable before worker delivery; admission and all later segments share this intent. */
interface RunStopInput extends ResourceOwner {
  userId: string
  streamId: string
}

function stopLocation(input: RunStopInput) {
  const owner = resourceScopeFromOwner(input)
  const table =
    owner.kind === 'organization' ? copilotOrganizationRequestStops : copilotRequestStops
  const ownerMatch =
    owner.kind === 'organization'
      ? eq(copilotOrganizationRequestStops.organizationId, owner.organizationId)
      : eq(copilotRequestStops.workspaceId, owner.workspaceId)
  return {
    table,
    predicate: and(eq(table.userId, input.userId), ownerMatch, eq(table.streamId, input.streamId)),
  }
}

export async function requestRunStop(
  input: RunStopInput & {
    chatId?: string
  }
) {
  resourceScopeFromOwner(input)
  return withRunAdmissionLock(input.userId, input.streamId, async (tx) => {
    const [run] = await tx
      .select()
      .from(copilotRuns)
      .where(and(eq(copilotRuns.userId, input.userId), eq(copilotRuns.streamId, input.streamId)))
      .limit(1)
    if (
      run &&
      ((run.workspaceId ?? null) !== (input.workspaceId ?? null) ||
        (run.organizationId ?? null) !== (input.organizationId ?? null) ||
        (input.chatId && run.chatId !== input.chatId))
    )
      return run
    await recordRunStopTx(tx, input, Boolean(run))
    return run ?? null
  })
}

/**
 * Records Stop for one stream in the caller's transaction: the durable intent every later
 * segment and the worker's run-control read observe, closed tool admission, and settled
 * desktop calls. `admitted` is false when no run row exists yet to close.
 */
async function recordRunStopTx(tx: DbTransaction, input: RunStopInput, admitted = true) {
  const { userId, streamId } = input
  const owner = resourceScopeFromOwner(input)
  if (owner.kind === 'organization') {
    await tx
      .insert(copilotOrganizationRequestStops)
      .values({ userId, organizationId: owner.organizationId, streamId })
      .onConflictDoNothing()
  } else {
    await tx
      .insert(copilotRequestStops)
      .values({ userId, workspaceId: owner.workspaceId, streamId })
      .onConflictDoNothing()
  }
  if (!admitted) return
  const stoppedRuns = and(eq(copilotRuns.userId, userId), eq(copilotRuns.streamId, streamId))
  await tx
    .update(copilotRuns)
    .set({ toolAdmissionClosedAt: sql`coalesce(${copilotRuns.toolAdmissionClosedAt}, now())` })
    .where(stoppedRuns)
  await cancelOpenDesktopToolCalls(tx, stoppedRuns, userId)
}

type StoppedSandboxProcess = SessionProcessIdentity & { toolCallId: string }

/** The run a Stop is delivered to. */
export interface RunStopTarget {
  id: string
  streamId: string
  userId: string
  chatId: string
  desktopDeviceId: string | null
}

/** The client workflows and sandbox commands a stopped run started, read once its admission closed. */
export interface StoppedRunWork {
  clientWorkflowExecutionIds: string[]
  /** Runs its calls started and left running past the call (`getDetachedWorkflowExecutions`). */
  detachedWorkflowExecutionIds: string[]
  sandboxProcesses: StoppedSandboxProcess[]
}

/**
 * A run a removal stopped. Its work is read in the removal's own transaction, before a hard
 * delete cascades those rows away.
 */
export interface StoppedRun extends RunStopTarget, StoppedRunWork {}

type LiveRunScope =
  | { chatIds: string[] }
  | { userId: string }
  | { workspaceId: string }
  | { userId: string; workspaceIds: string[] }
  | { userId: string; organizationId: string }

function liveRunScopeCondition(scope: LiveRunScope): SQL | undefined {
  if ('chatIds' in scope) return inArray(copilotRuns.chatId, scope.chatIds)
  if ('organizationId' in scope)
    return and(
      eq(copilotRuns.userId, scope.userId),
      eq(copilotRuns.organizationId, scope.organizationId)
    )
  if ('workspaceIds' in scope)
    return and(
      eq(copilotRuns.userId, scope.userId),
      inArray(copilotRuns.workspaceId, scope.workspaceIds)
    )
  if ('workspaceId' in scope) return eq(copilotRuns.workspaceId, scope.workspaceId)
  return eq(copilotRuns.userId, scope.userId)
}

/** Of these workspaces, the ones where the user still has an unfinished Chat run. */
export async function findWorkspacesWithLiveRunsTx(
  tx: DbTransaction,
  userId: string,
  workspaceIds: string[]
): Promise<string[]> {
  if (workspaceIds.length === 0) return []
  const rows = await tx
    .selectDistinct({ workspaceId: copilotRuns.workspaceId })
    .from(copilotRuns)
    .where(
      and(
        eq(copilotRuns.userId, userId),
        inArray(copilotRuns.workspaceId, workspaceIds),
        notInArray(copilotRuns.status, TERMINAL_RUN_STATUSES)
      )
    )
  return rows.flatMap(({ workspaceId }) => (workspaceId ? [workspaceId] : []))
}

/**
 * Stops every unfinished run in `scope` inside the removal's own transaction, so Stop commits
 * exactly when the removal does: a restored chat cannot revive the run and a takeover never
 * adopts it. Rows a hard delete cascades away take their Stop with them; run control then
 * answers Stop because the chat or owner is gone. Callers deliver the returned runs' Stop with
 * `deliverRunStops` after commit.
 */
export async function stopLiveRunsTx(
  tx: DbTransaction,
  scope: LiveRunScope
): Promise<StoppedRun[]> {
  if (
    ('chatIds' in scope && scope.chatIds.length === 0) ||
    ('workspaceIds' in scope && scope.workspaceIds.length === 0)
  )
    return []
  const rows = await tx
    .select({
      id: copilotRuns.id,
      streamId: copilotRuns.streamId,
      userId: copilotRuns.userId,
      chatId: copilotRuns.chatId,
      workspaceId: copilotRuns.workspaceId,
      organizationId: copilotRuns.organizationId,
      desktopDeviceId: copilotRuns.desktopDeviceId,
    })
    .from(copilotRuns)
    .where(and(liveRunScopeCondition(scope), notInArray(copilotRuns.status, TERMINAL_RUN_STATUSES)))
  const stopped: StoppedRun[] = []
  for (const {
    id,
    streamId,
    userId,
    chatId,
    workspaceId,
    organizationId,
    desktopDeviceId,
  } of rows) {
    /** A run with no single owner has no Stop row to write; run control already answers Stop. */
    if (Boolean(workspaceId) !== Boolean(organizationId))
      await recordRunStopTx(tx, { streamId, userId, workspaceId, organizationId })
    stopped.push({
      id,
      streamId,
      userId,
      chatId,
      desktopDeviceId,
      clientWorkflowExecutionIds: await getUnsettledClientWorkflowExecutions(streamId, userId, tx),
      detachedWorkflowExecutionIds: await getDetachedWorkflowExecutions(streamId, userId, tx),
      sandboxProcesses: await getUnsettledStreamSandboxProcesses(streamId, userId, tx),
    })
  }
  return stopped
}

/**
 * Settles the stopped runs' open desktop calls in the transaction that closes their admission, so
 * none can be claimed afterwards and none is left looking live. A call nobody claimed never
 * started; one the desktop claimed may already have acted. Each result is sealed like the
 * desktop's own report, so a waiter still listening restores it.
 */
async function cancelOpenDesktopToolCalls(
  tx: RunAdmissionTransaction,
  stoppedRuns: SQL | undefined,
  userId: string
) {
  const openCalls = await tx
    .select({
      toolCallId: copilotAsyncToolCalls.toolCallId,
      runId: copilotAsyncToolCalls.runId,
      toolName: copilotAsyncToolCalls.toolName,
      args: copilotAsyncToolCalls.args,
      status: copilotAsyncToolCalls.status,
      result: copilotAsyncToolCalls.result,
    })
    .from(copilotAsyncToolCalls)
    .where(
      and(
        inArray(
          copilotAsyncToolCalls.runId,
          tx.select({ id: copilotRuns.id }).from(copilotRuns).where(stoppedRuns)
        ),
        // A background confirmation can detach a running call to `delivered`.
        inArray(copilotAsyncToolCalls.status, [
          ASYNC_TOOL_STATUS.pending,
          ASYNC_TOOL_STATUS.running,
          ASYNC_TOOL_STATUS.delivered,
        ])
      )
    )
    .for('update')
  for (const call of openCalls) {
    if (!isDesktopToolCall(call.toolName, toRecordOrNull(call.args) ?? undefined)) continue
    const neverStarted = call.status === ASYNC_TOOL_STATUS.pending
    const message = neverStarted ? STOPPED_BEFORE_START_MESSAGE : STOPPED_WHILE_RUNNING_MESSAGE
    const data = neverStarted
      ? { error: message, notStarted: true }
      : { error: message, outcomeUnknown: true, doNotRetry: true }
    const result = await sealClientToolSettlement(call.result, {
      toolCallId: call.toolCallId,
      runId: call.runId,
      userId,
      message,
      data,
    })
    await tx
      .update(copilotAsyncToolCalls)
      .set({
        status: ASYNC_TOOL_STATUS.cancelled,
        result,
        error: message,
        claimedBy: null,
        claimedAt: null,
        completedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(eq(copilotAsyncToolCalls.toolCallId, call.toolCallId))
  }
}

export async function isRunStopRequested(input: RunStopInput): Promise<boolean> {
  const { table, predicate } = stopLocation(input)
  const [stop] = await db.select({ streamId: table.streamId }).from(table).where(predicate).limit(1)
  return !!stop
}

export async function createRunSegment(input: CreateRunSegmentInput) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsCreateRunSegment,
    'INSERT',
    'copilot_runs',
    {
      [TraceAttr.CopilotExecutionId]: input.executionId,
      [TraceAttr.ChatId]: input.chatId,
      [TraceAttr.StreamId]: input.streamId,
      [TraceAttr.UserId]: input.userId,
      [TraceAttr.CopilotRunParentId]: input.parentRunId ?? undefined,
      [TraceAttr.CopilotRunAgent]: input.agent ?? undefined,
      [TraceAttr.CopilotRunModel]: input.model ?? undefined,
      [TraceAttr.CopilotRunProvider]: input.provider ?? undefined,
      [TraceAttr.CopilotRunStatus]: input.status ?? 'active',
    },
    () => withRunAdmissionLock(input.userId, input.streamId, (tx) => insertRunSegment(tx, input))
  )
}

/**
 * Caller holds the Stop/admission lock; its related chat writes commit with this run. The
 * chat row is read FOR SHARE, after that lock as chat admission takes it, so a soft delete
 * either commits first and this run starts stopped, or waits and then stops this run.
 */
export async function insertRunSegment(tx: RunAdmissionTransaction, input: CreateRunSegmentInput) {
  const [chat] = await tx
    .select({
      workspaceId: copilotChats.workspaceId,
      organizationId: copilotChats.organizationId,
      deletedAt: copilotChats.deletedAt,
      suspendedAt: user.suspendedAt,
    })
    .from(copilotChats)
    .innerJoin(user, eq(user.id, copilotChats.userId))
    .where(and(eq(copilotChats.id, input.chatId), eq(copilotChats.userId, input.userId)))
    .for('share')
  const inheritsOwner = !input.workspaceId && !input.organizationId
  const workspaceId = inheritsOwner ? chat?.workspaceId : input.workspaceId
  const organizationId = inheritsOwner ? chat?.organizationId : input.organizationId
  const { table, predicate } = stopLocation({ ...input, workspaceId, organizationId })
  const [stop] = await tx
    .select({ stoppedAt: table.stoppedAt })
    .from(table)
    .where(predicate)
    .limit(1)
  const closedAt = stop?.stoppedAt ?? chat?.deletedAt ?? chat?.suspendedAt
  if (chat?.suspendedAt && !stop) {
    await recordRunStopTx(tx, { ...input, workspaceId, organizationId }, false)
  }
  const [run] = await tx
    .insert(copilotRuns)
    .values({
      ...(input.id ? { id: input.id } : {}),
      executionId: input.executionId,
      parentRunId: input.parentRunId ?? null,
      chatId: input.chatId,
      userId: input.userId,
      workflowId: input.workflowId ?? null,
      workspaceId: workspaceId ?? null,
      organizationId: organizationId ?? null,
      streamId: input.streamId,
      toolExecutionVersion: SIM_TOOL_EXECUTION_VERSION,
      agent: input.agent ?? null,
      model: input.model ?? null,
      provider: input.provider ?? null,
      requestContext: input.requestContext ?? {},
      desktopDeviceId: input.desktopDeviceId ?? null,
      status: closedAt ? 'cancelled' : (input.status ?? 'active'),
      ...(closedAt ? { completedAt: sql`now()`, toolAdmissionClosedAt: closedAt } : {}),
    })
    .returning()
  if (!run) throw new Error('Run admission did not return its persisted identity')
  return run
}

export async function updateRunStatus(
  runId: string,
  status: CopilotRunStatus,
  updates: {
    completedAt?: Date | null
    error?: string | null
  } = {},
  controllerToken?: string
) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsUpdateRunStatus,
    'UPDATE',
    'copilot_runs',
    {
      [TraceAttr.RunId]: runId,
      [TraceAttr.CopilotRunStatus]: status,
      [TraceAttr.CopilotRunHasError]: !!updates.error,
      [TraceAttr.CopilotRunHasCompletedAt]: !!updates.completedAt,
    },
    async () => {
      const [run] = await db
        .update(copilotRuns)
        .set({
          status,
          ...(TERMINAL_RUN_STATUSES.includes(status)
            ? { toolAdmissionClosedAt: sql`coalesce(${copilotRuns.toolAdmissionClosedAt}, now())` }
            : {}),
          completedAt: TERMINAL_RUN_STATUSES.includes(status)
            ? (updates.completedAt ?? sql`now()`)
            : updates.completedAt,
          error: updates.error,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(copilotRuns.id, runId),
            notInArray(copilotRuns.status, TERMINAL_RUN_STATUSES),
            controllerToken
              ? sql`${copilotRuns.requestContext}->>'controllerToken' = ${controllerToken}`
              : undefined
          )
        )
        .returning({ id: copilotRuns.id, status: copilotRuns.status })
      return run ?? null
    }
  )
}

/** Persist admission without replacing recovery intent or any concurrently updated context. */
export async function recordRunBillingAdmission(
  runId: string,
  admission: BillingAdmission,
  controllerToken: string
) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsUpdateRunStatus,
    'UPDATE',
    'copilot_runs',
    { [TraceAttr.RunId]: runId },
    async () => {
      const [run] = await db
        .update(copilotRuns)
        .set({
          requestContext: sql`jsonb_set(${copilotRuns.requestContext}, '{recovery,billingAdmission}', ${JSON.stringify(admission)}::jsonb)`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(copilotRuns.id, runId),
            notInArray(copilotRuns.status, TERMINAL_RUN_STATUSES),
            sql`${copilotRuns.requestContext}->>'controllerToken' = ${controllerToken}`,
            isDurableStreamRun(copilotRuns.requestContext)
          )
        )
        .returning({ id: copilotRuns.id, status: copilotRuns.status })
      return run ?? null
    }
  )
}

/**
 * The secret authority a turn was admitted with, for a lane that rebuilds its tool context from
 * the worker's request instead of inheriting the turn's. Headless runs record it at admission; an
 * interactive chat narrows it only in assistant mode, so its saved request decides. Anything
 * else — no run, another user's or chat's run, an unrecorded headless run — mounts nothing.
 */
export async function getRunSecretAuthority(input: {
  streamId: string
  userId: string
  chatId: string
}): Promise<TurnSecretAuthority> {
  const [run] = await db
    .select({
      chatId: copilotRuns.chatId,
      recorded: sql<unknown>`${copilotRuns.requestContext}->'secretAuthority'`,
      recoveryKind: sql<string | null>`${copilotRuns.requestContext}->'recovery'->>'kind'`,
      requestMode: sql<
        string | null
      >`COALESCE(${copilotRuns.requestContext}->'recovery'->>'requestMode', ${copilotRuns.requestContext}->'recovery'->'request'->>'mode')`,
    })
    .from(copilotRuns)
    .where(and(eq(copilotRuns.streamId, input.streamId), eq(copilotRuns.userId, input.userId)))
    .limit(1)
  if (!run || run.chatId !== input.chatId) return NO_SECRET_AUTHORITY

  if (run.recorded !== null)
    return parseRecordedSecretAuthority(run.recorded) ?? NO_SECRET_AUTHORITY
  if (run.recoveryKind === 'interactive_stream' && run.requestMode !== 'assistant') {
    return {
      secretMountPolicy: { ...DEFAULT_SECRET_MOUNT_POLICY },
      secretActorUserId: input.userId,
    }
  }
  return NO_SECRET_AUTHORITY
}

// Un-instrumented: called from a 4 Hz resume poll; per-call spans
// swamped traces. Use Prom histograms if latency visibility is needed.
export async function getLatestRunForStream(streamId: string, userId?: string) {
  const conditions = userId
    ? and(eq(copilotRuns.streamId, streamId), eq(copilotRuns.userId, userId))
    : eq(copilotRuns.streamId, streamId)
  const [run] = await db
    .select()
    .from(copilotRuns)
    .where(conditions)
    .orderBy(desc(copilotRuns.startedAt))
    .limit(1)
  return run ?? null
}

export async function getRunSegment(runId: string) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsGetRunSegment,
    'SELECT',
    'copilot_runs',
    { [TraceAttr.RunId]: runId },
    async () => {
      const [run] = await db
        .select({
          id: copilotRuns.id,
          userId: copilotRuns.userId,
          status: copilotRuns.status,
          workflowId: copilotRuns.workflowId,
          // Needed to scope an "allow for this chat" decision to its chat.
          chatId: copilotRuns.chatId,
          // Needed to resolve the deciding user's permission group.
          workspaceId: copilotRuns.workspaceId,
          organizationId: copilotRuns.organizationId,
          // Stop, a newer turn, or completion close admission; nothing may start after that.
          toolAdmissionClosedAt: copilotRuns.toolAdmissionClosedAt,
          // A bound run's desktop calls belong to its device's background executor alone.
          desktopDeviceId: copilotRuns.desktopDeviceId,
        })
        .from(copilotRuns)
        .where(eq(copilotRuns.id, runId))
        .limit(1)
      return run ?? null
    }
  )
}

export async function upsertAsyncToolCall(input: {
  runId?: string | null
  checkpointId?: string | null
  toolCallId: string
  toolName: string
  args?: Record<string, unknown>
  executableName?: string
  targetWorkspaceId?: string
  executionRetryable?: boolean
  assistantAction?: typeof copilotAsyncToolCalls.$inferInsert.assistantAction
  status?: CopilotAsyncToolStatus
  sealedContext?: AsyncCompletionData
  /** The call is held for the user's decision before anything may run it. */
  permissionRequested?: boolean
  /** When the call must be settled by; the first row written for the call keeps its own. */
  executionDeadlineAt?: Date
}) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsUpsertAsyncToolCall,
    'UPSERT',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: input.toolCallId,
      [TraceAttr.ToolName]: input.toolName,
      [TraceAttr.CopilotAsyncToolStatus]: input.status ?? 'pending',
      [TraceAttr.RunId]: input.runId ?? undefined,
    },
    async () => {
      const args = sanitizeValueForJsonb(input.args ?? {})
      const executableName = input.executableName ?? input.toolName
      const assertInvocation = (record: typeof copilotAsyncToolCalls.$inferSelect) => {
        if (input.runId && record.runId !== input.runId) {
          throw new AsyncToolCallOwnershipError()
        }
        if (
          record.toolName !== input.toolName ||
          !isDeepStrictEqual(record.args, args) ||
          !isDeepStrictEqual(record.assistantAction, input.assistantAction ?? null) ||
          (record.executableName !== null &&
            (record.executableName !== executableName ||
              record.targetWorkspaceId !== (input.targetWorkspaceId ?? null) ||
              record.executionRetryable !== (input.executionRetryable ?? true)))
        ) {
          throw new AsyncToolCallOwnershipError(
            'Async tool call does not match its persisted invocation'
          )
        }
      }
      const existing = await getAsyncToolCall(input.toolCallId)
      if (existing) {
        assertInvocation(existing)
        return existing
      }

      const incomingStatus = input.status ?? 'pending'
      const effectiveRunId = input.runId ?? null
      if (!effectiveRunId) {
        logger.warn('upsertAsyncToolCall missing runId and no existing row', {
          toolCallId: input.toolCallId,
          toolName: input.toolName,
          status: input.status ?? 'pending',
        })
        return null
      }

      const now = new Date()
      const sealedContext = sanitizeValueForJsonb(input.sealedContext)
      const [row] = await traceMothershipQuery('INSERT', 'copilot_async_tool_calls', () =>
        db
          .insert(copilotAsyncToolCalls)
          .values({
            runId: effectiveRunId,
            checkpointId: input.checkpointId ?? null,
            toolCallId: input.toolCallId,
            toolName: input.toolName,
            args,
            executableName,
            targetWorkspaceId: input.targetWorkspaceId ?? null,
            executionRetryable: input.executionRetryable ?? true,
            assistantAction: input.assistantAction ?? null,
            status: incomingStatus,
            ...(sealedContext !== undefined ? { result: sealedContext } : {}),
            ...(input.permissionRequested ? { permissionRequestedAt: now } : {}),
            ...(input.executionDeadlineAt
              ? { executionDeadlineAt: input.executionDeadlineAt }
              : {}),
            updatedAt: now,
          })
          .onConflictDoNothing()
          .returning()
      )

      const persisted = row ?? (await getAsyncToolCall(input.toolCallId))
      if (persisted) assertInvocation(persisted)
      return persisted
    }
  )
}

export async function getAsyncToolCall(toolCallId: string) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsGetAsyncToolCall,
    'SELECT',
    'copilot_async_tool_calls',
    { [TraceAttr.ToolCallId]: toolCallId },
    async () => {
      const [row] = await db
        .select()
        .from(copilotAsyncToolCalls)
        .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
        .limit(1)
      return row ?? null
    }
  )
}

/**
 * The execution owner a status change must still belong to, and what its lease must be: `live`
 * (the default) for the owner's own result, `any` where a late but real result beats the
 * outcome-unknown settlement nobody has written yet, and `lapsed` for that settlement itself, so
 * it loses to a renewal.
 */
interface ExecutionOwnerFence {
  token: string
  lease?: 'live' | 'any' | 'lapsed'
}

async function markAsyncToolStatus(
  toolCallId: string,
  status: CopilotAsyncToolStatus,
  updates: {
    claimedBy?: string | null
    claimedAt?: Date | null
    result?: AsyncCompletionData | null
    error?: string | null
    completedAt?: Date | null
    executionSettledAt?: Date
    executionRevokedAt?: Date
  } = {},
  expectedStatuses?: CopilotAsyncToolStatus[],
  expectedClaimedBy?: string,
  expectedOwner?: ExecutionOwnerFence
) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: toolCallId,
      [TraceAttr.CopilotAsyncToolStatus]: status,
      [TraceAttr.CopilotAsyncToolHasError]: !!updates.error,
      [TraceAttr.CopilotAsyncToolClaimedBy]: expectedClaimedBy ?? updates.claimedBy ?? undefined,
    },
    async () => {
      const claimedAt =
        updates.claimedAt !== undefined
          ? updates.claimedAt
          : status === 'running' && updates.claimedBy
            ? new Date()
            : undefined

      const [row] = await db
        .update(copilotAsyncToolCalls)
        .set({
          status,
          claimedBy: updates.claimedBy,
          claimedAt,
          // Results carry client/page-derived text; lone UTF-16 surrogates or
          // NULs in it would make the jsonb write throw (invalid JSON input).
          result: sanitizeValueForJsonb(updates.result),
          error: updates.error,
          completedAt: updates.completedAt,
          executionSettledAt: updates.executionSettledAt,
          executionRevokedAt: updates.executionRevokedAt,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(copilotAsyncToolCalls.toolCallId, toolCallId),
            expectedStatuses ? inArray(copilotAsyncToolCalls.status, expectedStatuses) : undefined,
            expectedClaimedBy ? eq(copilotAsyncToolCalls.claimedBy, expectedClaimedBy) : undefined,
            expectedOwner
              ? and(
                  eq(copilotAsyncToolCalls.executionOwnerToken, expectedOwner.token),
                  isNull(copilotAsyncToolCalls.executionRevokedAt),
                  expectedOwner.lease === 'any'
                    ? undefined
                    : expectedOwner.lease === 'lapsed'
                      ? sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} <= clock_timestamp()`
                      : sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} > clock_timestamp()`
                )
              : undefined
          )
        )
        .returning()

      return row ?? null
    }
  )
}

export async function markAsyncToolRunning(toolCallId: string, claimedBy: string) {
  return markAsyncToolStatus(toolCallId, 'running', { claimedBy })
}

/**
 * Locks the call's run and runs `claim` only while the run still admits tools, so a claim and Stop
 * serialize on the run row: nothing is claimed once tool admission has closed.
 */
async function claimUnderRunAdmission<T>(
  call: { toolCallId: string; runId: string; userId: string; desktopDeviceId?: string },
  claimedBy: string,
  requireCurrentVersion: boolean,
  claim: (tx: RunAdmissionTransaction, thisCall: SQL | undefined) => Promise<T>,
  transaction?: DbTransaction
): Promise<T | { outcome: 'closed' } | { outcome: 'existing' }> {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: call.toolCallId,
      [TraceAttr.RunId]: call.runId,
      [TraceAttr.CopilotAsyncToolClaimedBy]: claimedBy,
    },
    () => {
      const execute = async (
        tx: DbTransaction
      ): Promise<T | { outcome: 'closed' } | { outcome: 'existing' }> => {
        const [run] = await traceMothershipQuery('SELECT FOR UPDATE', 'copilot_runs', () =>
          tx
            .select({
              toolExecutionVersion: copilotRuns.toolExecutionVersion,
              toolAdmissionClosedAt: copilotRuns.toolAdmissionClosedAt,
              status: copilotRuns.status,
            })
            .from(copilotRuns)
            .where(
              and(
                eq(copilotRuns.id, call.runId),
                eq(copilotRuns.userId, call.userId),
                call.desktopDeviceId
                  ? eq(copilotRuns.desktopDeviceId, call.desktopDeviceId)
                  : undefined
              )
            )
            .for('update')
        )
        // The run is not bound to the claiming device: the call is not this device's to take.
        if (!run && call.desktopDeviceId) return { outcome: 'existing' }
        if (!run || (requireCurrentVersion && !supportsSimToolExecution(run.toolExecutionVersion)))
          throw new Error('Tool execution ownership is unavailable for this run')
        if (run.toolAdmissionClosedAt || TERMINAL_RUN_STATUSES.includes(run.status))
          return { outcome: 'closed' }
        return claim(
          tx,
          and(
            eq(copilotAsyncToolCalls.toolCallId, call.toolCallId),
            eq(copilotAsyncToolCalls.runId, call.runId)
          )
        )
      }
      return transaction ? execute(transaction) : traceMothershipTransaction('claim_tool', execute)
    }
  )
}

export type ToolExecutionClaim =
  | { outcome: 'claimed' }
  /** Stop, a newer turn, or the run's end closed tool admission. */
  | { outcome: 'closed' }
  /** Already claimed or settled. */
  | { outcome: 'existing' }

/** A Sim handler's claim, which also reports an unclaimed call too late to start. */
export type SimToolExecutionClaim =
  | Exclude<ToolExecutionClaim, { outcome: 'claimed' }>
  | {
      outcome: 'claimed'
      invocation: {
        executableName: string | null
        targetWorkspaceId: string | null
        args: Record<string, unknown>
        assistantAction?: typeof copilotAsyncToolCalls.$inferSelect.assistantAction
      }
    }
  | { outcome: 'awaiting_permission' }
  | { outcome: 'permission_denied' }
  /** Admitted but unclaimed, with too little of its deadline left to start: nothing ran it. */
  | { outcome: 'too_late' }

/**
 * Every condition at once, typed as a condition: drizzle's `and` may return undefined, which a
 * negation would render as `NOT (NULL)` and match nothing.
 */
function allOf(...conditions: SQL[]): SQL {
  return sql`(${sql.join(
    conditions.map((condition) => sql`(${condition})`),
    sql` and `
  )})`
}

/**
 * A Sim handler's execution of a call that has no result yet. Only a Sim handler sets
 * `executionStartedAt` without a browser workflow execution, so desktop and browser
 * executions, which settle their own lapses, never match.
 */
const unfinishedSimExecution = allOf(
  eq(copilotAsyncToolCalls.status, ASYNC_TOOL_STATUS.running),
  isNotNull(copilotAsyncToolCalls.executionStartedAt),
  isNull(copilotAsyncToolCalls.executionSettledAt),
  isNull(copilotAsyncToolCalls.executionRevokedAt),
  isNull(copilotAsyncToolCalls.clientWorkflowExecutionId)
)

/**
 * A call whose deadline leaves less than the minimum start budget, so nothing may start it: no
 * re-run and no claim. A call without a deadline never matches.
 */
const tooLateToStart = sql`(${copilotAsyncToolCalls.executionDeadlineAt} IS NOT NULL AND ${copilotAsyncToolCalls.executionDeadlineAt} < clock_timestamp() + ${SIM_TOOL_MIN_START_BUDGET_MS} * interval '1 millisecond')`

/**
 * A call past its deadline plus the resume grace: the resume wait's ceiling for it (`run.ts`), past
 * which nothing still waits for its result. A call without a deadline never matches.
 */
const pastResumeGiveUp = sql`(${copilotAsyncToolCalls.executionDeadlineAt} IS NOT NULL AND ${copilotAsyncToolCalls.executionDeadlineAt} + ${TOOL_WATCHDOG_RESUME_GRACE_MS} * interval '1 millisecond' <= clock_timestamp())`

/** A call nothing claimed or started whose deadline leaves too little to start it. */
const pendingTooLateToStart = allOf(
  eq(copilotAsyncToolCalls.status, ASYNC_TOOL_STATUS.pending),
  isNull(copilotAsyncToolCalls.executionStartedAt),
  tooLateToStart
)

/**
 * A Sim execution whose owner died before recording a result: its lease lapsed, which a live
 * owner's heartbeat never lets happen. A takeover runs it again until it has started
 * {@link SIM_TOOL_EXECUTION_MAX_ATTEMPTS} times, while enough of its deadline remains.
 */
const interruptedSimExecution = allOf(
  unfinishedSimExecution,
  eq(copilotAsyncToolCalls.executionRetryable, true),
  sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} <= clock_timestamp()`,
  lt(copilotAsyncToolCalls.executionAttempts, SIM_TOOL_EXECUTION_MAX_ATTEMPTS),
  not(tooLateToStart)
)

/**
 * An interrupted execution a takeover may still run again: its run still admits tools. Another
 * call's wait or workbench access must not revoke it as interrupted before that re-run.
 */
const rerunnableSimExecution = allOf(
  interruptedSimExecution,
  sql`EXISTS (SELECT 1 FROM ${copilotRuns} r WHERE r.id = ${copilotAsyncToolCalls.runId} AND r.tool_admission_closed_at IS NULL AND r.status NOT IN (${sql.join(
    TERMINAL_RUN_STATUSES.map((status) => sql`${status}`),
    sql`, `
  )}))`
)

/**
 * Sim claims a call it is about to execute under an execution lease; a terminal result never
 * releases it. The claim takes a call's first execution, or re-runs one whose owner died
 * mid-execution: the new owner token fences the dead owner out, since its renewals and its
 * result both require the token and an unexpired lease. A pending call too late to start is left
 * unclaimed, under the same admission check, for its caller to settle as never run.
 */
async function claimSimToolExecution(
  owner: SimToolExecutionOwner,
  assistant: boolean,
  transaction?: DbTransaction
): Promise<SimToolExecutionClaim> {
  return await claimUnderRunAdmission(
    owner,
    'sim-stream',
    true,
    async (tx, thisCall) => {
      const startedAt = new Date()
      const [claimed] = await traceMothershipQuery('UPDATE', 'copilot_async_tool_calls', () =>
        tx
          .update(copilotAsyncToolCalls)
          .set({
            status: ASYNC_TOOL_STATUS.running,
            claimedBy: 'sim-stream',
            claimedAt: startedAt,
            executionStartedAt: startedAt,
            executionOwnerToken: owner.ownerToken,
            executionLeaseExpiresAt: sql`clock_timestamp() + ${SIM_TOOL_EXECUTION_LEASE_SECONDS} * interval '1 second'`,
            executionAttempts: sql`${copilotAsyncToolCalls.executionAttempts} + 1`,
            updatedAt: startedAt,
          })
          .where(
            and(
              thisCall,
              executableToolPermission(),
              assistant
                ? isNotNull(copilotAsyncToolCalls.assistantAction)
                : isNull(copilotAsyncToolCalls.assistantAction),
              or(
                and(
                  isNull(copilotAsyncToolCalls.executionStartedAt),
                  inArray(copilotAsyncToolCalls.status, [
                    ASYNC_TOOL_STATUS.pending,
                    ASYNC_TOOL_STATUS.running,
                  ]),
                  not(pendingTooLateToStart)
                ),
                interruptedSimExecution
              )
            )
          )
          .returning({
            executableName: copilotAsyncToolCalls.executableName,
            targetWorkspaceId: copilotAsyncToolCalls.targetWorkspaceId,
            args: copilotAsyncToolCalls.args,
            approvedArgs: copilotAsyncToolCalls.approvedArgs,
            assistantAction: copilotAsyncToolCalls.assistantAction,
          })
      )
      if (claimed) {
        const args = toRecordOrNull(claimed.approvedArgs ?? claimed.args)
        if (!args) throw new Error('Tool execution arguments are unavailable')
        return {
          outcome: 'claimed',
          invocation: {
            executableName: claimed.executableName,
            targetWorkspaceId: claimed.targetWorkspaceId,
            args,
            assistantAction: claimed.assistantAction,
          },
        } as const
      }
      const [record] = await traceMothershipQuery('SELECT', 'copilot_async_tool_calls', () =>
        tx
          .select({
            tooLate: sql<boolean>`${pendingTooLateToStart}`,
            status: copilotAsyncToolCalls.status,
            permissionRequestedAt: copilotAsyncToolCalls.permissionRequestedAt,
            permissionDecision: copilotAsyncToolCalls.permissionDecision,
          })
          .from(copilotAsyncToolCalls)
          .where(thisCall)
      )
      if (!record) throw new Error('Tool execution record is unavailable')
      if (
        assistant &&
        record.status === ASYNC_TOOL_STATUS.pending &&
        record.permissionDecision === 'skip'
      )
        return { outcome: 'permission_denied' } as const
      if (record.status === ASYNC_TOOL_STATUS.pending && isAwaitingToolPermission(record)) {
        return { outcome: 'awaiting_permission' } as const
      }
      return record.tooLate
        ? ({ outcome: 'too_late' } as const)
        : ({ outcome: 'existing' } as const)
    },
    transaction
  )
}

/** Ordinary execution cannot admit a call bound to an Assistant permission policy. */
export function claimToolExecution(owner: SimToolExecutionOwner): Promise<SimToolExecutionClaim> {
  return claimSimToolExecution(owner, false)
}

/** Called inside the authorized Assistant use case, after current account and policy locks. */
export async function claimAssistantToolExecution(
  owner: SimToolExecutionOwner,
  transaction: DbTransaction
): Promise<SimToolExecutionClaim> {
  const [currentTurn] = await transaction
    .select({ id: copilotRuns.id })
    .from(copilotRuns)
    .innerJoin(copilotChats, eq(copilotChats.id, copilotRuns.chatId))
    .where(
      and(
        eq(copilotRuns.id, owner.runId),
        eq(copilotRuns.userId, owner.userId),
        eq(copilotChats.userId, owner.userId),
        eq(copilotChats.conversationId, copilotRuns.streamId),
        isNull(copilotChats.deletedAt)
      )
    )
    .for('share', { of: copilotChats })
    .limit(1)
  if (!currentTurn) return { outcome: 'closed' }
  return claimSimToolExecution(owner, true, transaction)
}

/** The desktop app acting on a pending call it was handed, before any effect on the machine. */
export interface DesktopToolCallClaimant {
  toolCallId: string
  runId: string
  userId: string
  claimedBy: DesktopToolClaimOwner
  /**
   * Set when the desktop's background executor claims a call Sim offered it on a run bound to
   * `deviceId`: the claim then also takes the execution lease under `ownerToken`. It does not mark
   * a Sim execution as started: no Sim handler runs, so the call never holds up Stop's
   * settlement or the next turn's workbench, whatever the device does after.
   */
  executor?: { deviceId: string; ownerToken: string }
  /**
   * Set when the chat view claims a call that runs long enough to need a lease (an import): the
   * claim takes the execution lease under the chat view's session token, and the chat view renews
   * it while the import runs. Without renewals the lease lapses as the default tool budget would.
   */
  chatView?: { ownerToken: string }
}

export type DesktopToolCallClaim =
  | ToolExecutionClaim
  /** Held for the user's decision, and not allowed (yet). */
  | { outcome: 'awaiting_permission' }

/**
 * The desktop app claims a pending call before crossing the Electron boundary, so a replayed
 * renderer event cannot click, type, or run a command twice, and a call held for the user's
 * decision only once they allowed it. A background executor's claim also requires the run to be
 * bound to its device.
 */
export async function claimDesktopToolCall(
  claimant: DesktopToolCallClaimant
): Promise<DesktopToolCallClaim> {
  const { executor, chatView } = claimant
  const leaseOwnerToken = executor?.ownerToken ?? chatView?.ownerToken
  return await claimUnderRunAdmission(
    { ...claimant, desktopDeviceId: executor?.deviceId },
    claimant.claimedBy,
    false,
    async (tx, thisCall): Promise<DesktopToolCallClaim> => {
      const claimedAt = new Date()
      const [claimed] = await traceMothershipQuery('UPDATE', 'copilot_async_tool_calls', () =>
        tx
          .update(copilotAsyncToolCalls)
          .set({
            status: ASYNC_TOOL_STATUS.running,
            claimedBy: claimant.claimedBy,
            claimedAt,
            updatedAt: claimedAt,
            ...(leaseOwnerToken
              ? {
                  executionOwnerToken: leaseOwnerToken,
                  executionLeaseExpiresAt: sql`clock_timestamp() + ${SIM_TOOL_EXECUTION_LEASE_SECONDS} * interval '1 second'`,
                }
              : {}),
          })
          .where(
            and(
              thisCall,
              eq(copilotAsyncToolCalls.status, ASYNC_TOOL_STATUS.pending),
              not(tooLateToStart),
              // The executor takes only a call Sim offered it, inside its pickup window; once the
              // window closed the call belongs to its not-started settlement.
              executor
                ? sql`${copilotAsyncToolCalls.pickupDeadlineAt} > clock_timestamp()`
                : or(
                    isNull(copilotAsyncToolCalls.pickupDeadlineAt),
                    sql`${copilotAsyncToolCalls.pickupDeadlineAt} > clock_timestamp()`
                  ),
              executableToolPermission()
            )
          )
          .returning({ id: copilotAsyncToolCalls.id })
      )
      if (claimed) return { outcome: 'claimed' }
      const [record] = await traceMothershipQuery('SELECT', 'copilot_async_tool_calls', () =>
        tx
          .select({
            status: copilotAsyncToolCalls.status,
            permissionRequestedAt: copilotAsyncToolCalls.permissionRequestedAt,
            permissionDecision: copilotAsyncToolCalls.permissionDecision,
          })
          .from(copilotAsyncToolCalls)
          .where(thisCall)
      )
      if (!record) throw new Error('Tool execution record is unavailable')
      return record.status === ASYNC_TOOL_STATUS.pending && isAwaitingToolPermission(record)
        ? { outcome: 'awaiting_permission' }
        : { outcome: 'existing' }
    }
  )
}

/**
 * Expired ownership cannot be renewed, even before a follower has observed the expiry. With
 * `desktop`, the call must still be running on a run bound to that device, so a call Stop settled
 * cannot be renewed either, nor one past its deadline plus the resume grace: its lease then lapses
 * and the call settles as outcome unknown.
 */
export async function renewSimToolExecutionLease(
  owner: SimToolExecutionOwner,
  desktop?: { deviceId: string } | { chatView: true }
): Promise<boolean> {
  const [renewed] = await db
    .update(copilotAsyncToolCalls)
    .set({
      executionLeaseExpiresAt: sql`clock_timestamp() + ${SIM_TOOL_EXECUTION_LEASE_SECONDS} * interval '1 second'`,
    })
    .where(
      and(
        eq(copilotAsyncToolCalls.toolCallId, owner.toolCallId),
        eq(copilotAsyncToolCalls.runId, owner.runId),
        eq(copilotAsyncToolCalls.executionOwnerToken, owner.ownerToken),
        isNull(copilotAsyncToolCalls.executionSettledAt),
        isNull(copilotAsyncToolCalls.executionRevokedAt),
        sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} > clock_timestamp()`,
        sql`EXISTS (SELECT 1 FROM ${copilotRuns} r WHERE r.id = ${copilotAsyncToolCalls.runId} AND r.user_id = ${owner.userId})`,
        desktop
          ? and(
              eq(copilotAsyncToolCalls.status, ASYNC_TOOL_STATUS.running),
              not(pastResumeGiveUp),
              'deviceId' in desktop
                ? sql`EXISTS (SELECT 1 FROM ${copilotRuns} r WHERE r.id = ${copilotAsyncToolCalls.runId} AND r.desktop_device_id = ${desktop.deviceId})`
                : and(
                    eq(copilotAsyncToolCalls.claimedBy, DESKTOP_TOOL_CLAIM_OWNER.files),
                    sql`EXISTS (SELECT 1 FROM ${copilotRuns} r WHERE r.id = ${copilotAsyncToolCalls.runId} AND r.desktop_device_id IS NULL)`
                  )
            )
          : undefined
      )
    )
    .returning({ id: copilotAsyncToolCalls.id })
  return !!renewed
}

/**
 * How much longer the chat view's renewed lease keeps a desktop call it is running alive, in ms,
 * on the database clock; null once the lease lapsed or the call is not one the chat view holds.
 */
export async function getChatViewDesktopLeaseRemainingMs(
  toolCallId: string
): Promise<number | null> {
  const [row] = await db
    .select({
      remainingMs: sql<number>`extract(epoch from (${copilotAsyncToolCalls.executionLeaseExpiresAt} - clock_timestamp())) * 1000`,
    })
    .from(copilotAsyncToolCalls)
    .innerJoin(copilotRuns, eq(copilotRuns.id, copilotAsyncToolCalls.runId))
    .where(
      and(
        eq(copilotAsyncToolCalls.toolCallId, toolCallId),
        eq(copilotAsyncToolCalls.status, ASYNC_TOOL_STATUS.running),
        eq(copilotAsyncToolCalls.claimedBy, DESKTOP_TOOL_CLAIM_OWNER.files),
        isNotNull(copilotAsyncToolCalls.executionOwnerToken),
        isNull(copilotAsyncToolCalls.executionSettledAt),
        isNull(copilotAsyncToolCalls.executionRevokedAt),
        isNull(copilotRuns.desktopDeviceId),
        sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} > clock_timestamp()`
      )
    )
    .limit(1)
  return row ? Number(row.remainingMs) : null
}

/**
 * Why a lapsed execution ended without a result: once, after every re-run it was allowed, or
 * with too little of its deadline left to run again.
 */
const interruptionMessage = sql<string>`CASE WHEN ${copilotAsyncToolCalls.executionAttempts} >= ${SIM_TOOL_EXECUTION_MAX_ATTEMPTS} THEN ${EXHAUSTED_SIM_TOOL_MESSAGE}::text WHEN ${tooLateToStart} THEN ${DEADLINE_SIM_TOOL_MESSAGE}::text ELSE ${INTERRUPTED_SIM_TOOL_MESSAGE}::text END`

/**
 * Whether one of the run's Sim handlers is still running with its execution lease held. Its
 * controller renews that lease from the same process, so a run whose controller is gone holds
 * none once the lease lapses; until then, taking the run over would find the call neither
 * finished nor re-runnable.
 */
export async function hasLiveSimToolExecution(runId: string): Promise<boolean> {
  const [live] = await db
    .select({ id: copilotAsyncToolCalls.id })
    .from(copilotAsyncToolCalls)
    .where(
      and(
        eq(copilotAsyncToolCalls.runId, runId),
        unfinishedSimExecution,
        sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} > clock_timestamp()`
      )
    )
    .limit(1)
  return !!live
}

/**
 * Revocation ends local execution authority; recorded remote commands remain independently
 * unsettled. The waiting call's own lapsed execution is revoked; another call's is spared while
 * a takeover may still run it again.
 */
export async function revokeExpiredSimToolExecutions(input: {
  runId: string
  userId: string
  toolCallId: string
}) {
  return db.transaction((tx) =>
    revokeExpiredExecutions(
      tx,
      and(
        sql`EXISTS (SELECT 1 FROM ${copilotRuns} r WHERE r.id = ${copilotAsyncToolCalls.runId} AND r.id = ${input.runId}::uuid AND r.user_id = ${input.userId})`,
        or(eq(copilotAsyncToolCalls.toolCallId, input.toolCallId), not(rerunnableSimExecution))
      )
    )
  )
}

/**
 * Fails the run's lapsed executions that already started every time they may, or whose
 * deadline leaves too little to run again, so a takeover hands the model a clear failure for
 * each instead of running it again.
 */
export async function revokeExhaustedSimToolExecutions(runId: string) {
  return db.transaction((tx) =>
    revokeExpiredExecutions(
      tx,
      and(
        eq(copilotAsyncToolCalls.runId, runId),
        or(
          eq(copilotAsyncToolCalls.executionRetryable, false),
          gte(copilotAsyncToolCalls.executionAttempts, SIM_TOOL_EXECUTION_MAX_ATTEMPTS),
          tooLateToStart
        )
      )
    )
  )
}

async function revokeExpiredExecutions(tx: RunAdmissionTransaction, scope: SQL | undefined) {
  const revoked = await tx
    .update(copilotAsyncToolCalls)
    .set({ executionRevokedAt: sql`now()` })
    .where(
      and(
        scope,
        isNotNull(copilotAsyncToolCalls.executionOwnerToken),
        isNull(copilotAsyncToolCalls.executionSettledAt),
        isNull(copilotAsyncToolCalls.executionRevokedAt),
        isNull(copilotAsyncToolCalls.clientWorkflowExecutionId),
        // A desktop executor's lapsed lease is settled by its own wait and the stale-execution cron,
        // with a result that warns the action may already have taken effect.
        or(
          isNull(copilotAsyncToolCalls.claimedBy),
          notInArray(copilotAsyncToolCalls.claimedBy, Object.values(DESKTOP_TOOL_CLAIM_OWNER))
        ),
        sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} <= clock_timestamp()`
      )
    )
    .returning({ toolCallId: copilotAsyncToolCalls.toolCallId })
  if (revoked.length) {
    await tx
      .update(copilotAsyncToolCalls)
      .set({
        status: ASYNC_TOOL_STATUS.failed,
        result: sql`jsonb_build_object('error', ${interruptionMessage})`,
        error: interruptionMessage,
        claimedBy: null,
        claimedAt: null,
        completedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          inArray(
            copilotAsyncToolCalls.toolCallId,
            revoked.map((row) => row.toolCallId)
          ),
          inArray(copilotAsyncToolCalls.status, [
            ASYNC_TOOL_STATUS.pending,
            ASYNC_TOOL_STATUS.running,
          ])
        )
      )
  }
  return revoked
}

/** Called only by the owner after its handler and result processing have both ended. */
export async function settleSimToolExecution(
  toolCallId: string,
  ownerToken: string
): Promise<void> {
  return settleToolExecution(toolCallId, eq(copilotAsyncToolCalls.executionOwnerToken, ownerToken))
}

/** Browser workflow settlement proves completion using its reserved execution identity. */
export async function settleClientWorkflowToolExecution(
  toolCallId: string,
  executionId: string
): Promise<void> {
  return settleToolExecution(
    toolCallId,
    eq(copilotAsyncToolCalls.clientWorkflowExecutionId, executionId)
  )
}

async function settleToolExecution(toolCallId: string, ownership: SQL): Promise<void> {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: toolCallId,
    },
    async () => {
      const [row] = await db
        .update(copilotAsyncToolCalls)
        .set({ executionSettledAt: new Date() })
        .where(
          and(
            eq(copilotAsyncToolCalls.toolCallId, toolCallId),
            ownership,
            isNotNull(copilotAsyncToolCalls.executionStartedAt),
            isNull(copilotAsyncToolCalls.executionSettledAt)
          )
        )
        .returning({ id: copilotAsyncToolCalls.id })
      if (!row) throw new Error('Tool execution settlement could not be recorded')
    }
  )
}

/** Stop and command dispatch serialize on the same run row, including commands within a running tool. */
export async function recordSimSandboxProcess(
  input: SimToolExecutionOwner & {
    process: SessionProcessIdentity
  }
): Promise<void> {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    { [TraceAttr.ToolCallId]: input.toolCallId, [TraceAttr.RunId]: input.runId },
    () =>
      db.transaction(async (tx) => {
        const [run] = await tx
          .select({
            version: copilotRuns.toolExecutionVersion,
            closedAt: copilotRuns.toolAdmissionClosedAt,
            status: copilotRuns.status,
          })
          .from(copilotRuns)
          .where(and(eq(copilotRuns.id, input.runId), eq(copilotRuns.userId, input.userId)))
          .for('update')
        if (
          !run ||
          !supportsSimToolExecution(run.version) ||
          run.closedAt ||
          TERMINAL_RUN_STATUSES.includes(run.status)
        ) {
          throw new Error('Sandbox command admission is closed or unavailable')
        }
        const { id, sandboxId, sessionKey, providerId } = input.process
        const entry = JSON.stringify({
          [id]: {
            sandboxId,
            sessionKey,
            settled: false,
            ownerToken: input.ownerToken,
            ...(providerId ? { providerId } : {}),
          },
        })
        const [row] = await tx
          .update(copilotAsyncToolCalls)
          .set({
            sandboxProcesses: sql`${copilotAsyncToolCalls.sandboxProcesses} || ${entry}::jsonb`,
          })
          .where(
            and(
              eq(copilotAsyncToolCalls.toolCallId, input.toolCallId),
              eq(copilotAsyncToolCalls.runId, input.runId),
              isNotNull(copilotAsyncToolCalls.executionStartedAt),
              isNull(copilotAsyncToolCalls.executionSettledAt),
              eq(copilotAsyncToolCalls.executionOwnerToken, input.ownerToken),
              isNull(copilotAsyncToolCalls.executionRevokedAt),
              sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} > clock_timestamp()`,
              sql`NOT (${copilotAsyncToolCalls.sandboxProcesses} ? ${id})`
            )
          )
          .returning({ id: copilotAsyncToolCalls.id })
        if (!row) throw new Error('Sandbox command ownership could not be recorded')
      })
  )
}

export async function settleSimSandboxProcess(
  toolCallId: string,
  processId: string
): Promise<void> {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    { [TraceAttr.ToolCallId]: toolCallId },
    async () => {
      const [row] = await db
        .update(copilotAsyncToolCalls)
        .set({
          sandboxProcesses: sql`jsonb_set(${copilotAsyncToolCalls.sandboxProcesses}, ARRAY[${processId}, 'settled'], 'true'::jsonb, false)`,
        })
        .where(
          and(
            eq(copilotAsyncToolCalls.toolCallId, toolCallId),
            sql`${copilotAsyncToolCalls.sandboxProcesses} ? ${processId}`
          )
        )
        .returning({ id: copilotAsyncToolCalls.id })
      if (!row) throw new Error('Sandbox command settlement could not be recorded')
    }
  )
}

export async function getUnsettledStreamSandboxProcesses(
  streamId: string,
  userId: string,
  executor: DbOrTx = db
): Promise<StoppedSandboxProcess[]> {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsGetRunSegment,
    'SELECT',
    'copilot_async_tool_calls',
    { [TraceAttr.StreamId]: streamId, [TraceAttr.UserId]: userId },
    async () => {
      const rows = await executor
        .select({
          toolCallId: copilotAsyncToolCalls.toolCallId,
          processes: copilotAsyncToolCalls.sandboxProcesses,
        })
        .from(copilotAsyncToolCalls)
        .innerJoin(copilotRuns, eq(copilotAsyncToolCalls.runId, copilotRuns.id))
        .where(
          and(
            eq(copilotRuns.streamId, streamId),
            eq(copilotRuns.userId, userId),
            isNotNull(copilotRuns.toolAdmissionClosedAt),
            isNotNull(copilotAsyncToolCalls.executionStartedAt),
            sql`EXISTS (SELECT 1 FROM jsonb_each(${copilotAsyncToolCalls.sandboxProcesses}) AS process WHERE process.value->>'settled' IS DISTINCT FROM 'true')`
          )
        )
      return rows.flatMap(({ toolCallId, processes }) =>
        Object.entries(processes).flatMap(([id, process]) =>
          process.settled
            ? []
            : [
                {
                  id,
                  sandboxId: process.sandboxId,
                  sessionKey: process.sessionKey,
                  ...(process.providerId ? { providerId: process.providerId } : {}),
                  toolCallId,
                },
              ]
        )
      )
    }
  )
}

export interface WorkbenchRecoveryState {
  handlersPending: boolean
  processes: Array<SessionProcessIdentity & { toolCallId: string }>
}

/** Private sandbox callbacks must still belong to the admitted caller, chat and live tool lease. */
export async function isActiveSandboxResourceOwner(
  input: SimToolExecutionOwner & { chatId: string; workspaceId?: string; organizationId?: string }
): Promise<boolean> {
  if (Boolean(input.workspaceId) === Boolean(input.organizationId)) return false
  const [owner] = await db
    .select({ id: copilotAsyncToolCalls.id })
    .from(copilotAsyncToolCalls)
    .innerJoin(copilotRuns, eq(copilotRuns.id, copilotAsyncToolCalls.runId))
    .innerJoin(copilotChats, eq(copilotChats.id, copilotRuns.chatId))
    .where(
      and(
        eq(copilotRuns.id, input.runId),
        eq(copilotRuns.userId, input.userId),
        eq(copilotRuns.chatId, input.chatId),
        input.workspaceId
          ? eq(copilotRuns.workspaceId, input.workspaceId)
          : isNull(copilotRuns.workspaceId),
        input.organizationId
          ? eq(copilotRuns.organizationId, input.organizationId)
          : isNull(copilotRuns.organizationId),
        eq(copilotChats.userId, input.userId),
        input.workspaceId
          ? eq(copilotChats.workspaceId, input.workspaceId)
          : isNull(copilotChats.workspaceId),
        input.organizationId
          ? eq(copilotChats.organizationId, input.organizationId)
          : isNull(copilotChats.organizationId),
        isNull(copilotChats.deletedAt),
        isNull(copilotRuns.toolAdmissionClosedAt),
        notInArray(copilotRuns.status, TERMINAL_RUN_STATUSES),
        eq(copilotAsyncToolCalls.toolCallId, input.toolCallId),
        eq(copilotAsyncToolCalls.executionOwnerToken, input.ownerToken),
        isNotNull(copilotAsyncToolCalls.executionStartedAt),
        isNull(copilotAsyncToolCalls.executionSettledAt),
        isNull(copilotAsyncToolCalls.executionRevokedAt),
        sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} > clock_timestamp()`
      )
    )
    .limit(1)
  return Boolean(owner)
}

/** A successor fences prior admission before checking the handlers and commands that already started. */
export async function prepareWorkbenchAccess(
  input: SimToolExecutionOwner & {
    sessionKey: string
  }
): Promise<WorkbenchRecoveryState> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`)
    const [owner] = await tx
      .select({ chatId: copilotRuns.chatId })
      .from(copilotRuns)
      .where(and(eq(copilotRuns.id, input.runId), eq(copilotRuns.userId, input.userId)))
      .limit(1)
    if (!owner || chatSandboxSessionKey(owner.chatId) !== input.sessionKey) {
      throw new Error('Workbench does not belong to this tool execution')
    }
    const [claim] = await tx
      .select({ processes: copilotAsyncToolCalls.sandboxProcesses })
      .from(copilotAsyncToolCalls)
      .where(
        and(
          eq(copilotAsyncToolCalls.runId, input.runId),
          eq(copilotAsyncToolCalls.toolCallId, input.toolCallId),
          isNotNull(copilotAsyncToolCalls.executionStartedAt),
          isNull(copilotAsyncToolCalls.clientWorkflowExecutionId),
          isNull(copilotAsyncToolCalls.executionSettledAt),
          eq(copilotAsyncToolCalls.executionOwnerToken, input.ownerToken),
          isNull(copilotAsyncToolCalls.executionRevokedAt),
          sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} > clock_timestamp()`
        )
      )
      .limit(1)
    if (!claim) throw new Error('Workbench access requires an active tool execution')
    const [latest] = await tx
      .select({
        id: copilotRuns.id,
        toolExecutionVersion: copilotRuns.toolExecutionVersion,
        toolAdmissionClosedAt: copilotRuns.toolAdmissionClosedAt,
        status: copilotRuns.status,
      })
      .from(copilotRuns)
      .where(
        and(
          eq(copilotRuns.chatId, owner.chatId),
          eq(copilotRuns.userId, input.userId),
          sql`EXISTS (SELECT 1 FROM ${copilotAsyncToolCalls} claimed WHERE claimed.run_id = ${copilotRuns.id} AND claimed.execution_started_at IS NOT NULL)`
        )
      )
      .for('update')
      .orderBy(desc(copilotRuns.startedAt), desc(copilotRuns.id))
      .limit(1)
    if (
      !latest ||
      latest.id !== input.runId ||
      !supportsSimToolExecution(latest.toolExecutionVersion) ||
      latest.toolAdmissionClosedAt ||
      TERMINAL_RUN_STATUSES.includes(latest.status)
    ) {
      throw new Error('Workbench execution is closed or superseded by a newer turn')
    }
    const olderThanOwner = sql`(${copilotRuns.startedAt}, ${copilotRuns.id}) < (SELECT owned.started_at, owned.id FROM ${copilotRuns} owned WHERE owned.id = ${input.runId}::uuid)`
    await tx
      .update(copilotRuns)
      .set({ toolAdmissionClosedAt: sql`now()` })
      .where(
        and(
          eq(copilotRuns.chatId, owner.chatId),
          eq(copilotRuns.userId, input.userId),
          ne(copilotRuns.id, input.runId),
          olderThanOwner,
          isNull(copilotRuns.toolAdmissionClosedAt)
        )
      )
    await revokeExpiredExecutions(
      tx,
      and(
        sql`EXISTS (SELECT 1 FROM ${copilotRuns} r WHERE r.id = ${copilotAsyncToolCalls.runId} AND r.chat_id = ${owner.chatId} AND r.user_id = ${input.userId})`,
        /** This run was just verified to admit tools; every older run's admission just closed. */
        not(allOf(eq(copilotAsyncToolCalls.runId, input.runId), interruptedSimExecution))
      )
    )
    const previous = await tx
      .select({
        settledAt: copilotAsyncToolCalls.executionSettledAt,
        revokedAt: copilotAsyncToolCalls.executionRevokedAt,
        toolCallId: copilotAsyncToolCalls.toolCallId,
        executableName: copilotAsyncToolCalls.executableName,
        processes: copilotAsyncToolCalls.sandboxProcesses,
      })
      .from(copilotAsyncToolCalls)
      .innerJoin(copilotRuns, eq(copilotAsyncToolCalls.runId, copilotRuns.id))
      .where(
        and(
          eq(copilotRuns.chatId, owner.chatId),
          eq(copilotRuns.userId, input.userId),
          or(
            and(ne(copilotRuns.id, input.runId), olderThanOwner),
            and(
              eq(copilotRuns.id, input.runId),
              ne(copilotAsyncToolCalls.toolCallId, input.toolCallId),
              isNotNull(copilotAsyncToolCalls.executionRevokedAt)
            )
          ),
          isNotNull(copilotAsyncToolCalls.executionStartedAt),
          isNull(copilotAsyncToolCalls.clientWorkflowExecutionId),
          or(
            isNull(copilotAsyncToolCalls.executionSettledAt),
            sql`EXISTS (SELECT 1 FROM jsonb_each(${copilotAsyncToolCalls.sandboxProcesses}) AS process WHERE process.value->>'settled' IS DISTINCT FROM 'true')`
          )
        )
      )
    /**
     * A re-run's earlier attempts may have left commands running on the remote workbench, which
     * outlive the Sim process that started them; they are stopped like any earlier call's.
     */
    /** A sibling awaiting its re-run has no live handler, but its dead attempt's commands may still run. */
    const rerunnableSiblings = await tx
      .select({
        toolCallId: copilotAsyncToolCalls.toolCallId,
        processes: copilotAsyncToolCalls.sandboxProcesses,
      })
      .from(copilotAsyncToolCalls)
      .where(
        and(
          eq(copilotAsyncToolCalls.runId, input.runId),
          ne(copilotAsyncToolCalls.toolCallId, input.toolCallId),
          interruptedSimExecution
        )
      )
    const earlierAttempts = {
      toolCallId: input.toolCallId,
      processes: Object.fromEntries(
        Object.entries(claim.processes).filter(
          ([, process]) => process.ownerToken !== input.ownerToken
        )
      ),
    }
    const processes = [...previous, ...rerunnableSiblings, earlierAttempts].flatMap((row) =>
      Object.entries(row.processes).flatMap(([id, process]) =>
        process.settled
          ? []
          : [
              {
                id,
                sandboxId: process.sandboxId,
                sessionKey: process.sessionKey,
                ...(process.providerId ? { providerId: process.providerId } : {}),
                toolCallId: row.toolCallId,
              },
            ]
      )
    )
    if (processes.some((process) => process.sessionKey !== input.sessionKey))
      throw new Error('Recorded workbench ownership does not match this chat')
    return {
      // A workflow tool's run never touches the workbench, and one answered running outlives its turn.
      handlersPending: previous.some(
        (row) =>
          !row.settledAt &&
          !row.revokedAt &&
          !(row.executableName && isWorkflowToolName(row.executableName))
      ),
      processes,
    }
  })
}

/**
 * Whether another tool execution in the owner's chat may still hold a live workbench handle:
 * started, neither settled nor revoked, and still leased. A handler that has lost its lease has
 * aborted its own work. Workflow tools never touch the workbench.
 */
export async function hasOtherLiveWorkbenchExecution(
  owner: SimToolExecutionOwner
): Promise<boolean> {
  const rows = await db
    .select({ executableName: copilotAsyncToolCalls.executableName })
    .from(copilotAsyncToolCalls)
    .innerJoin(copilotRuns, eq(copilotAsyncToolCalls.runId, copilotRuns.id))
    .where(
      and(
        sql`${copilotRuns.chatId} = (SELECT owned.chat_id FROM ${copilotRuns} owned WHERE owned.id = ${owner.runId}::uuid AND owned.user_id = ${owner.userId})`,
        eq(copilotRuns.userId, owner.userId),
        ne(copilotAsyncToolCalls.toolCallId, owner.toolCallId),
        isNotNull(copilotAsyncToolCalls.executionStartedAt),
        isNull(copilotAsyncToolCalls.executionSettledAt),
        isNull(copilotAsyncToolCalls.executionRevokedAt),
        isNull(copilotAsyncToolCalls.clientWorkflowExecutionId),
        sql`${copilotAsyncToolCalls.executionLeaseExpiresAt} > clock_timestamp()`
      )
    )
  return rows.some((row) => !(row.executableName && isWorkflowToolName(row.executableName)))
}

/** A missing/pre-versioned run is not a proof of quiescence. */
export async function closeStreamToolAdmission(streamId: string, userId: string): Promise<boolean> {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsUpdateRunStatus,
    'UPDATE',
    'copilot_runs',
    {
      [TraceAttr.StreamId]: streamId,
      [TraceAttr.UserId]: userId,
    },
    async () => {
      const [run] = await db
        .update(copilotRuns)
        .set({
          toolAdmissionClosedAt: sql`coalesce(${copilotRuns.toolAdmissionClosedAt}, now())`,
        })
        .where(and(eq(copilotRuns.streamId, streamId), eq(copilotRuns.userId, userId)))
        .returning({ version: copilotRuns.toolExecutionVersion })
      return supportsSimToolExecution(run?.version)
    }
  )
}

export async function areStreamToolExecutionsSettled(
  streamId: string,
  userId: string
): Promise<boolean> {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsGetRunSegment,
    'SELECT',
    'copilot_runs',
    {
      [TraceAttr.StreamId]: streamId,
      [TraceAttr.UserId]: userId,
    },
    async () => {
      const [run] = await db
        .select({ id: copilotRuns.id })
        .from(copilotRuns)
        .where(
          and(
            eq(copilotRuns.streamId, streamId),
            eq(copilotRuns.userId, userId),
            inArray(copilotRuns.toolExecutionVersion, [...SUPPORTED_SIM_TOOL_EXECUTION_VERSIONS]),
            isNotNull(copilotRuns.toolAdmissionClosedAt)
          )
        )
      if (!run) return false
      const [pending] = await db
        .select({ id: copilotAsyncToolCalls.id })
        .from(copilotAsyncToolCalls)
        .where(
          and(
            eq(copilotAsyncToolCalls.runId, run.id),
            isNotNull(copilotAsyncToolCalls.executionStartedAt),
            or(
              isNull(copilotAsyncToolCalls.executionSettledAt),
              sql`EXISTS (SELECT 1 FROM jsonb_each(${copilotAsyncToolCalls.sandboxProcesses}) AS process WHERE process.value->>'settled' IS DISTINCT FROM 'true')`
            )
          )
        )
        .limit(1)
      return !pending
    }
  )
}

/** Execution IDs reserved by this run's browser-facing workflow handlers, independent of tool results. */
export async function getUnsettledClientWorkflowExecutions(
  streamId: string,
  userId: string,
  executor: DbOrTx = db
) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsGetRunSegment,
    'SELECT',
    'copilot_async_tool_calls',
    { [TraceAttr.StreamId]: streamId, [TraceAttr.UserId]: userId },
    async () => {
      const rows = await executor
        .select({ executionId: copilotAsyncToolCalls.clientWorkflowExecutionId })
        .from(copilotAsyncToolCalls)
        .innerJoin(copilotRuns, eq(copilotRuns.id, copilotAsyncToolCalls.runId))
        .where(
          and(
            eq(copilotRuns.streamId, streamId),
            eq(copilotRuns.userId, userId),
            inArray(copilotRuns.toolExecutionVersion, [...SUPPORTED_SIM_TOOL_EXECUTION_VERSIONS]),
            isNotNull(copilotRuns.toolAdmissionClosedAt),
            isNotNull(copilotAsyncToolCalls.clientWorkflowExecutionId),
            isNotNull(copilotAsyncToolCalls.executionStartedAt),
            isNull(copilotAsyncToolCalls.executionSettledAt)
          )
        )
      return rows.flatMap((row) => (row.executionId ? [row.executionId] : []))
    }
  )
}

/** The fields of a stored call that say whether it left a workflow run going, read as text. */
interface DetachedRunCall {
  executableName: string | null
  /** `args.request.invocation.argv` of a `sim_cli` call. */
  argv: unknown
  exitCode: string | null
  stdout: string | null
  status: string | null
  executionId: string | null
}

/**
 * The workflow execution a settled call started and left running: a `workflows run` the CLI
 * answered still running (exit 4 and its run record), or a workflow tool answered still running
 * (`WorkflowToolRunningResult`). A run the call only waited on (`workflows runs wait`) is not
 * one: another run started it.
 */
export function detachedWorkflowExecutionId(call: DetachedRunCall): string | undefined {
  if (call.executableName === 'sim_cli') {
    const argv = call.argv
    // The command path, wherever global flags (`--output json`) put it, never `workflows runs`.
    const end = Array.isArray(argv) && argv.includes('--') ? argv.indexOf('--') : undefined
    const tokens = Array.isArray(argv) ? argv.slice(0, end) : []
    if (!tokens.some((token, index) => token === 'workflows' && tokens[index + 1] === 'run'))
      return undefined
    if (call.exitCode !== '4' || call.stdout === null) return undefined
    try {
      const record = toRecordOrNull(JSON.parse(call.stdout))
      return record?.status === 'running' && typeof record.runId === 'string'
        ? record.runId
        : undefined
    } catch {
      return undefined
    }
  }
  return call.status === 'running' && call.executionId !== null ? call.executionId : undefined
}

/**
 * Workflow executions this run's calls started and left running past the call, and that are still
 * running: what a Stop cancels beyond the calls still open, since a detached run takes no call's
 * abort signal. A run whose log has settled or paused is left alone: a paused run waits on a
 * person, not on this turn, and the durable cancel flag would fail its resume under the same
 * execution id. A run with no log yet may still be starting, so it is cancelled.
 */
export async function getDetachedWorkflowExecutions(
  streamId: string,
  userId: string,
  executor: DbOrTx = db
) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsGetRunSegment,
    'SELECT',
    'copilot_async_tool_calls',
    { [TraceAttr.StreamId]: streamId, [TraceAttr.UserId]: userId },
    async () => {
      const { args, result } = copilotAsyncToolCalls
      // Only what `detachedWorkflowExecutionId` reads; an exit-4 `sim_cli` stdout is its run record.
      const rows: DetachedRunCall[] = await executor
        .select({
          executableName: copilotAsyncToolCalls.executableName,
          argv: sql<unknown>`${args} #> '{request,invocation,argv}'`,
          exitCode: sql<string | null>`${result} ->> 'exitCode'`,
          stdout: sql<string | null>`${result} ->> 'stdout'`,
          status: sql<string | null>`${result} ->> 'status'`,
          executionId: sql<string | null>`${result} ->> 'executionId'`,
        })
        .from(copilotAsyncToolCalls)
        .innerJoin(copilotRuns, eq(copilotRuns.id, copilotAsyncToolCalls.runId))
        .where(
          and(
            eq(copilotRuns.streamId, streamId),
            eq(copilotRuns.userId, userId),
            or(
              and(
                eq(copilotAsyncToolCalls.executableName, 'sim_cli'),
                sql`${result} ->> 'exitCode' = '4'`
              ),
              and(
                inArray(copilotAsyncToolCalls.executableName, [...WORKFLOW_TOOL_NAMES]),
                sql`${result} ->> 'status' = 'running'`
              )
            )
          )
        )
      const detached = [...new Set(rows.flatMap((row) => detachedWorkflowExecutionId(row) ?? []))]
      if (detached.length === 0) return []
      const settled = await executor
        .select({ executionId: workflowExecutionLogs.executionId })
        .from(workflowExecutionLogs)
        .where(
          and(
            inArray(workflowExecutionLogs.executionId, detached),
            ne(workflowExecutionLogs.status, 'running')
          )
        )
      const notRunning = new Set(settled.map((row) => row.executionId))
      return detached.filter((executionId) => !notRunning.has(executionId))
    }
  )
}

export function getClaimedWorkflowExecutionId(claimedBy: string | null | undefined) {
  if (!claimedBy?.startsWith(WORKFLOW_EXECUTION_CLAIM_PREFIX)) return undefined
  const executionId = claimedBy.slice(WORKFLOW_EXECUTION_CLAIM_PREFIX.length)
  return executionId.length > 0 ? executionId : undefined
}

/** Browser pickup and server fallback share the parent run's Stop/admission lock. */
export async function claimWorkflowToolExecution(
  toolCallId: string,
  executionId: string,
  executor: 'client' | 'sim'
) {
  const claimedBy = `${WORKFLOW_EXECUTION_CLAIM_PREFIX}${executionId}`
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: toolCallId,
      [TraceAttr.CopilotAsyncToolClaimedBy]: claimedBy,
    },
    () =>
      db.transaction(async (tx) => {
        const [run] = await tx
          .select({
            version: copilotRuns.toolExecutionVersion,
            status: copilotRuns.status,
            closedAt: copilotRuns.toolAdmissionClosedAt,
          })
          .from(copilotRuns)
          .innerJoin(copilotAsyncToolCalls, eq(copilotAsyncToolCalls.runId, copilotRuns.id))
          .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
          .for('update', { of: copilotRuns })
        if (
          !run ||
          !supportsSimToolExecution(run.version) ||
          run.closedAt ||
          TERMINAL_RUN_STATUSES.includes(run.status)
        )
          return null
        const now = new Date()
        const [row] = await tx
          .update(copilotAsyncToolCalls)
          .set({
            status: sql`CASE WHEN ${copilotAsyncToolCalls.status} = ${ASYNC_TOOL_STATUS.pending} THEN ${ASYNC_TOOL_STATUS.running} ELSE ${copilotAsyncToolCalls.status} END`,
            claimedBy,
            claimedAt: now,
            updatedAt: now,
            ...(executor === 'client'
              ? { executionStartedAt: now, clientWorkflowExecutionId: executionId }
              : {}),
          })
          .where(
            and(
              eq(copilotAsyncToolCalls.toolCallId, toolCallId),
              not(tooLateToStart),
              or(
                and(
                  isNull(copilotAsyncToolCalls.claimedBy),
                  isNull(copilotAsyncToolCalls.executionStartedAt),
                  or(
                    inArray(copilotAsyncToolCalls.status, [
                      ASYNC_TOOL_STATUS.running,
                      ASYNC_TOOL_STATUS.delivered,
                    ]),
                    and(
                      eq(copilotAsyncToolCalls.status, ASYNC_TOOL_STATUS.pending),
                      inArray(copilotAsyncToolCalls.permissionDecision, [
                        ...EXECUTABLE_TOOL_PERMISSION_DECISIONS,
                      ])
                    )
                  )
                ),
                /** Only the server re-runs a workflow whose Sim executor died; no browser resumes it. */
                executor === 'sim' ? interruptedSimExecution : undefined,
                /**
                 * A server claim that never started, such as one whose claimant died between
                 * claiming and starting. Nothing here checks the claimant is gone: what keeps
                 * the call to one execution is `claimToolExecution`, the only start, so if the
                 * earlier claimant is alive whichever starts second observes the first's result.
                 */
                executor === 'sim'
                  ? and(
                      like(copilotAsyncToolCalls.claimedBy, `${WORKFLOW_EXECUTION_CLAIM_PREFIX}%`),
                      isNull(copilotAsyncToolCalls.executionStartedAt),
                      isNull(copilotAsyncToolCalls.clientWorkflowExecutionId),
                      inArray(copilotAsyncToolCalls.status, [
                        ASYNC_TOOL_STATUS.running,
                        ASYNC_TOOL_STATUS.delivered,
                      ])
                    )
                  : undefined
              )
            )
          )
          .returning()
        return row ?? null
      })
  )
}

/**
 * Finalizes a client-bound workflow tool from its own settled execution. It
 * applies only while the call is still running under that execution's claim, so
 * a browser report or a background detach that landed first always wins.
 */
export async function completeClientWorkflowToolCall(
  input: CompleteAsyncToolCallInput,
  executionId: string
) {
  return await completeClaimedAsyncToolCall(
    input,
    `${WORKFLOW_EXECUTION_CLAIM_PREFIX}${executionId}`
  )
}

export async function releaseWorkflowToolExecutionClaim(toolCallId: string, executionId: string) {
  const claimedBy = `${WORKFLOW_EXECUTION_CLAIM_PREFIX}${executionId}`
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsReleaseClaim,
    'UPDATE',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: toolCallId,
      [TraceAttr.CopilotAsyncToolClaimedBy]: claimedBy,
    },
    async () => {
      const [row] = await db
        .update(copilotAsyncToolCalls)
        .set({
          claimedBy: null,
          claimedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(copilotAsyncToolCalls.toolCallId, toolCallId),
            eq(copilotAsyncToolCalls.claimedBy, claimedBy),
            inArray(copilotAsyncToolCalls.status, [
              ASYNC_TOOL_STATUS.running,
              ASYNC_TOOL_STATUS.delivered,
            ])
          )
        )
        .returning()
      return row ?? null
    }
  )
}

/**
 * Consumes the single file write of a claimed browser download. The admission remains set even if
 * storage or response delivery fails: neither failure proves that the file was not committed.
 * Native completion still owns the call's status, result, and claim fields.
 */
export async function claimBrowserDownloadSave(toolCallId: string): Promise<boolean> {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    { [TraceAttr.ToolCallId]: toolCallId },
    async () => {
      const now = new Date()
      const [claimed] = await db
        .update(copilotAsyncToolCalls)
        .set({ browserDownloadStartedAt: now, updatedAt: now })
        .where(
          and(
            eq(copilotAsyncToolCalls.toolCallId, toolCallId),
            eq(copilotAsyncToolCalls.toolName, 'browser_save_download'),
            eq(copilotAsyncToolCalls.status, ASYNC_TOOL_STATUS.running),
            eq(copilotAsyncToolCalls.claimedBy, DESKTOP_TOOL_CLAIM_OWNER.browser),
            isNull(copilotAsyncToolCalls.browserDownloadStartedAt)
          )
        )
        .returning({ toolCallId: copilotAsyncToolCalls.toolCallId })
      return Boolean(claimed)
    }
  )
}

export interface CompleteAsyncToolCallInput {
  toolCallId: string
  status: Extract<CopilotAsyncToolStatus, 'completed' | 'failed' | 'cancelled'>
  result?: AsyncCompletionData | null
  error?: string | null
}

async function completeAsyncToolCallFromStatuses(
  input: CompleteAsyncToolCallInput,
  expectedStatuses: CopilotAsyncToolStatus[],
  expectedClaimedBy?: string,
  expectedOwner?: ExecutionOwnerFence & { settles?: 'execution' | 'revocation' }
) {
  const completedAt = new Date()
  return await markAsyncToolStatus(
    input.toolCallId,
    input.status,
    {
      claimedBy: null,
      claimedAt: null,
      result: input.result ?? null,
      error: input.error ?? null,
      completedAt,
      ...(expectedOwner?.settles === 'execution' ? { executionSettledAt: completedAt } : {}),
      ...(expectedOwner?.settles === 'revocation' ? { executionRevokedAt: completedAt } : {}),
    },
    expectedStatuses,
    expectedClaimedBy,
    expectedOwner
  )
}

export async function completeAsyncToolCall(input: CompleteAsyncToolCallInput) {
  return await completeAsyncToolCallFromStatuses(input, [
    ASYNC_TOOL_STATUS.pending,
    ASYNC_TOOL_STATUS.running,
  ])
}

/** A stale handler cannot publish a success after losing its execution lease. */
export async function completeOwnedSimToolCall(
  input: CompleteAsyncToolCallInput,
  ownerToken: string
) {
  const row = await completeAsyncToolCallFromStatuses(
    input,
    [ASYNC_TOOL_STATUS.pending, ASYNC_TOOL_STATUS.running],
    undefined,
    { token: ownerToken }
  )
  if (!row) throw new SimToolExecutionLeaseLostError()
  return row
}

/**
 * Records a desktop executor's result for the running call its token still owns. A lapsed lease
 * does not block it: until the call is settled as lost, a late but real result is the better
 * answer. Stop settles the row under the same row lock, so a result never lands after it.
 */
export async function completeOwnedDesktopToolCall(
  input: CompleteAsyncToolCallInput,
  ownerToken: string
) {
  return await completeAsyncToolCallFromStatuses(input, [ASYNC_TOOL_STATUS.running], undefined, {
    token: ownerToken,
    lease: 'any',
    settles: 'execution',
  })
}

/**
 * Settles a desktop executor's call whose lease lapsed with this token still on it, revoking the
 * token so the device's late result is answered as superseded. A renewal wins over it.
 */
export async function completeLapsedDesktopToolCall(
  input: CompleteAsyncToolCallInput,
  ownerToken: string
) {
  return await completeAsyncToolCallFromStatuses(input, [ASYNC_TOOL_STATUS.running], undefined, {
    token: ownerToken,
    lease: 'lapsed',
    settles: 'revocation',
  })
}

/**
 * Finalizes a client tool only while it remains unclaimed. This is the inverse
 * CAS of the desktop claim (`claimDesktopToolCall`): exactly one of a renderer-side preclaim
 * failure or the native authorization claim may transition the pending row.
 */
export async function completePendingAsyncToolCall(input: CompleteAsyncToolCallInput) {
  return await completeAsyncToolCallFromStatuses(input, [ASYNC_TOOL_STATUS.pending])
}

/** Finalizes only the exact native claim that won a pending completion race. */
export async function completeClaimedAsyncToolCall(
  input: CompleteAsyncToolCallInput,
  claimedBy: string
) {
  return await completeAsyncToolCallFromStatuses(input, [ASYNC_TOOL_STATUS.running], claimedBy)
}

/**
 * Atomically detaches a live client tool after the browser reports that it is
 * continuing in the background. Whichever terminal or detach transition wins
 * is the only result eligible for publication.
 */
export async function detachAsyncToolCall(
  toolCallId: string,
  options?: { preserveClaim?: boolean }
) {
  return markAsyncToolStatus(
    toolCallId,
    ASYNC_TOOL_STATUS.delivered,
    options?.preserveClaim ? {} : { claimedBy: null, claimedAt: null },
    [ASYNC_TOOL_STATUS.pending, ASYNC_TOOL_STATUS.running]
  )
}

/**
 * Replaces an already-terminal async tool call from a trusted producer.
 *
 * Client workflow confirmations are persisted structurally first. The live
 * Copilot waiter uses this guarded update only after it has restored and
 * projected the server-owned workflow result.
 */
export async function replaceTerminalAsyncToolCallResult(input: {
  toolCallId: string
  status: AsyncTerminalStatus
  result: AsyncCompletionData | null
  error: string | null
  expectedResult?: AsyncCompletionData
}) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: input.toolCallId,
      [TraceAttr.CopilotAsyncToolStatus]: input.status,
      [TraceAttr.CopilotAsyncToolHasError]: !!input.error,
    },
    async () => {
      const [row] = await db
        .update(copilotAsyncToolCalls)
        .set({
          status: input.status,
          result: sanitizeValueForJsonb(input.result),
          error: input.error,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(copilotAsyncToolCalls.toolCallId, input.toolCallId),
            eq(copilotAsyncToolCalls.status, input.status),
            input.expectedResult !== undefined
              ? sql`${copilotAsyncToolCalls.result} = ${JSON.stringify(sanitizeValueForJsonb(input.expectedResult))}::jsonb`
              : undefined
          )
        )
        .returning()

      return row ?? null
    }
  )
}

/**
 * Records the user's answer to a tool permission prompt, exactly once.
 *
 * The `IS NULL` guard is what makes a decision final: two tabs (or a click
 * plus an "allow all") racing on the same prompt resolve to whichever write
 * lands first, and the loser gets `null` back rather than overwriting an
 * answer the orchestrator may already have acted on.
 */
export async function recordToolPermissionDecision(
  toolCallId: string,
  decision: CopilotToolPermissionDecision,
  options?: { approvedArgs: Record<string, unknown>; executor?: DbTransaction }
) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsMarkAsyncToolStatus,
    'UPDATE',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: toolCallId,
      [TraceAttr.CopilotAsyncToolPermissionDecision]: decision,
    },
    async () => {
      const now = new Date()
      const [row] = await (options?.executor ?? db)
        .update(copilotAsyncToolCalls)
        .set({
          permissionDecision: decision,
          permissionDecidedAt: now,
          ...(options && isExecutableToolPermissionDecision(decision)
            ? { approvedArgs: sanitizeValueForJsonb(options.approvedArgs) }
            : {}),
          // No pickup window runs while the user decides: a gated call is offered afresh once
          // allowed. A call that was never gated keeps the window it was offered with.
          pickupDeadlineAt: sql`CASE WHEN ${copilotAsyncToolCalls.permissionRequestedAt} IS NULL THEN ${copilotAsyncToolCalls.pickupDeadlineAt} END`,
          updatedAt: now,
        })
        .where(
          and(
            eq(copilotAsyncToolCalls.toolCallId, toolCallId),
            isNull(copilotAsyncToolCalls.permissionDecision),
            options?.executor ? undefined : isNull(copilotAsyncToolCalls.assistantAction),
            eq(copilotAsyncToolCalls.status, ASYNC_TOOL_STATUS.pending),
            isNull(copilotAsyncToolCalls.executionStartedAt),
            options
              ? sql`EXISTS (SELECT 1 FROM ${copilotRuns} r WHERE r.id = ${copilotAsyncToolCalls.runId} AND r.tool_execution_version = ${SIM_TOOL_EXECUTION_VERSION})`
              : undefined
          )
        )
        .returning()
      return row ?? null
    }
  )
}

export async function getAsyncToolCalls(toolCallIds: string[]) {
  if (toolCallIds.length === 0) return []
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsGetMany,
    'SELECT',
    'copilot_async_tool_calls',
    { [TraceAttr.CopilotAsyncToolIdsCount]: toolCallIds.length },
    async () =>
      db
        .select()
        .from(copilotAsyncToolCalls)
        .where(inArray(copilotAsyncToolCalls.toolCallId, toolCallIds))
  )
}

export async function claimCompletedAsyncToolCall(toolCallId: string, workerId: string) {
  return await withDbSpan(
    TraceSpan.CopilotAsyncRunsClaimCompleted,
    'UPDATE',
    'copilot_async_tool_calls',
    {
      [TraceAttr.ToolCallId]: toolCallId,
      [TraceAttr.CopilotAsyncToolWorkerId]: workerId,
    },
    async () => {
      const [row] = await db
        .update(copilotAsyncToolCalls)
        .set({
          claimedBy: workerId,
          claimedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(copilotAsyncToolCalls.toolCallId, toolCallId),
            inArray(copilotAsyncToolCalls.status, ['completed', 'failed', 'cancelled']),
            isNull(copilotAsyncToolCalls.claimedBy)
          )
        )
        .returning()
      return row ?? null
    }
  )
}
