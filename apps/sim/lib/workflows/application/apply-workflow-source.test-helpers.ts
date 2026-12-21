/**
 * Real PostgreSQL coverage for `applyWorkflowSource`: source read with `readWorkflowSource`,
 * edited as text, and written back. Each check reads the stored rows directly, so "nothing was
 * written" means the rows and `updated_at` are byte-identical, not that the use case said so.
 *
 * The concurrent canvas write is forced with the workflow row lock, as the operations conflict
 * suite does: a transaction holds the row, waits until the apply is queued behind it (its base
 * read and gates are done), then writes one subblock the way the realtime server's
 * `persistWorkflowOperation` does under the same lock. That function lives in `apps/realtime`,
 * which `apps/sim` may not import, so its lock-then-update is reproduced here.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { db, runOutsideTransactionContext } from '@sim/db'
import { auditLog, permissions, user, workflow, workflowBlocks, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { realtimeNotifyMockFns } from '@sim/testing/mocks/realtime-notify.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import type { BlockState, WorkflowState } from '@sim/workflow-types/workflow'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { DbOrTx } from '@/lib/db/types'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import {
  applyWorkflowSource,
  type ApplyWorkflowSourceInput,
} from '@/lib/workflows/application/apply-workflow-source'
import { readWorkflowSource } from '@/lib/workflows/application/read-workflow-source'
import { WorkflowSourceRejectedError } from '@/lib/workflows/application/source-error'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'

/** Fixture user who owns the workspace and every seeded workflow. */
export const ownerId = generateId()
/** Fixture workspace the owner administers. */
export const workspaceId = generateId()
/** Session principal for the owner. */
export const principal = createSessionPrincipal({ userId: ownerId, sessionId: generateId() })

const checks: { name: string; status: string; durationMs: number; error?: string }[] = []

/** Registers a test that records its name, outcome, and duration in this piece's check report. */
export function check(name: string, run: () => Promise<void>) {
  it(name, async () => {
    const started = performance.now()
    try {
      await run()
      checks.push({ name, status: 'passed', durationMs: performance.now() - started })
    } catch (error) {
      checks.push({
        name,
        status: 'failed',
        durationMs: performance.now() - started,
        error: getErrorMessage(error),
      })
      throw error
    }
  })
}

interface Seeded {
  workflowId: string
  startId: string
  scoreId: string
  edgeId: string
  variableId: string
}

/** Code of the seeded `Score` function block. */
export const SCORE_CODE = 'return 41 + 1'

/**
 * Seeds a workflow with a Start trigger wired to a `Score` function block and one `threshold`
 * variable; returns their ids.
 */
export async function seedWorkflow(): Promise<Seeded> {
  const workflowId = generateId()
  const startId = generateId()
  const scoreId = generateId()
  const edgeId = generateId()
  const variableId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: `Source apply ${workflowId}`,
    variables: { [variableId]: { id: variableId, name: 'threshold', type: 'number', value: 3 } },
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const blocks: Record<string, BlockState> = {
    [startId]: {
      id: startId,
      type: 'start_trigger',
      name: 'Start',
      position: { x: 0, y: 0 },
      subBlocks: {},
      outputs: {},
      enabled: true,
    },
    [scoreId]: {
      id: scoreId,
      type: 'function',
      name: 'Score',
      position: { x: 420, y: 80 },
      subBlocks: { code: { id: 'code', type: 'code', value: SCORE_CODE } },
      outputs: {},
      enabled: true,
    },
  }
  const state: WorkflowState = {
    blocks,
    edges: [{ id: edgeId, source: startId, target: scoreId }],
    loops: {},
    parallels: {},
  }
  const saved = await saveWorkflowToNormalizedTables(workflowId, state)
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
  return { workflowId, startId, scoreId, edgeId, variableId }
}

/** What `readWorkflowSource` returns: the source files, lock, and base. */
export type ReadWorkflowSourceResult = Awaited<ReturnType<typeof readWorkflowSource.execute>>

/** Reads the workflow's source as the owner. */
export function getSource(workflowId: string): Promise<ReadWorkflowSourceResult> {
  return withPermissionGroupScope(() =>
    readWorkflowSource.execute({ principal, input: { workflowId } })
  )
}

/** Applies edited `files` as the owner against the lock and base `source` was read with. */
export function apply(
  source: Pick<ReadWorkflowSourceResult, 'workflowId' | 'lock' | 'base'>,
  files: Record<string, string>,
  extra: Partial<ApplyWorkflowSourceInput> = {}
) {
  return withPermissionGroupScope(() =>
    applyWorkflowSource.execute({
      principal,
      input: {
        workflowId: source.workflowId,
        files,
        lock: source.lock,
        base: source.base,
        ...extra,
      },
    })
  )
}

/** The 1-based line and column where `needle` first starts in `text`. */
export function positionOf(text: string, needle: string): { line: number; column: number } {
  const index = text.indexOf(needle)
  expect(index, `the text holds "${needle}"`).toBeGreaterThanOrEqual(0)
  const before = text.slice(0, index)
  return { line: before.split('\n').length, column: index - before.lastIndexOf('\n') }
}

/** Replaces the one occurrence of `from` across the source files. */
export function edit(
  files: Record<string, string>,
  from: string,
  to: string
): Record<string, string> {
  const hits = Object.entries(files).filter(([, text]) => text.split(from).length === 2)
  expect(hits, `exactly one file holds "${from}" once`).toHaveLength(1)
  const [path, text] = hits[0]
  return { ...files, [path]: text.replace(from, to) }
}

interface StoredSnapshot {
  updatedAt: number
  state: Awaited<ReturnType<typeof loadWorkflowFromNormalizedTables>>
  variables: unknown
}

/**
 * The workflow's stored `updated_at` in milliseconds, variables, and normalized state, for
 * byte-for-byte comparison.
 */
export async function snapshot(workflowId: string): Promise<StoredSnapshot> {
  const [row] = await db
    .select({ updatedAt: workflow.updatedAt, variables: workflow.variables })
    .from(workflow)
    .where(eq(workflow.id, workflowId))
  return {
    updatedAt: row.updatedAt.getTime(),
    variables: row.variables,
    state: await loadWorkflowFromNormalizedTables(workflowId),
  }
}

async function applySourceAuditRows(workflowId: string) {
  const rows = await db
    .select({ metadata: auditLog.metadata })
    .from(auditLog)
    .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.resourceId, workflowId)))
  return rows.filter((row) => (row.metadata as { op?: string } | null)?.op === 'apply_source')
}

/** Audit entries are recorded after the use case returns; give the write a moment to land. */
export async function settledAuditRows(workflowId: string, expected: number) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const rows = await applySourceAuditRows(workflowId)
    if (rows.length >= expected) return rows
    await sleep(50)
  }
  return applySourceAuditRows(workflowId)
}

/** How many times the realtime notifier was told `workflowId` changed. */
export function notifiedFor(workflowId: string): number {
  return realtimeNotifyMockFns.mockNotifyWorkflowUpdated.mock.calls.filter(
    ([id]) => id === workflowId
  ).length
}

/**
 * Asserts the promise rejects with a `WorkflowSourceRejectedError` carrying a `code` diagnostic,
 * and returns that error.
 */
export async function expectRejected(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(WorkflowSourceRejectedError)
  const codes = (error as WorkflowSourceRejectedError).diagnostics.map((d) => d.code)
  expect(codes).toContain(code)
  return error as WorkflowSourceRejectedError
}

/** Seeds the owner, workspace and admin grant, and writes this piece's check report on teardown. */
export function registerSourceApplyFixture(reportPathEnv: string, defaultReportFile: string) {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: ownerId,
      name: 'Source apply fixture',
      email: `${ownerId}@source-apply.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Source apply',
      ownerId,
      billedAccountUserId: ownerId,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId: ownerId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })
  })

  afterAll(async () => {
    const reportPath = process.env[reportPathEnv] ?? resolve(`test-results/${defaultReportFile}`)
    await mkdir(dirname(reportPath), { recursive: true })
    await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
    await db.delete(auditLog).where(eq(auditLog.workspaceId, workspaceId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, ownerId))
  })
}

/** The realtime server's subblock write: one block's `sub_blocks` under the held row lock. */
export async function canvasSubBlockWrite(tx: DbOrTx, blockId: string, code: string) {
  const [row] = await tx
    .select({ subBlocks: workflowBlocks.subBlocks })
    .from(workflowBlocks)
    .where(eq(workflowBlocks.id, blockId))
  const subBlocks = row.subBlocks as Record<string, { value: unknown }>
  await tx
    .update(workflowBlocks)
    .set({
      updatedAt: new Date(),
      subBlocks: { ...subBlocks, code: { ...subBlocks.code, value: code } },
    })
    .where(eq(workflowBlocks.id, blockId))
}

/** A realtime subblock write of a value the source fingerprint ignores, such as `triggerPath`. */
export async function canvasSubBlockSet(
  tx: DbOrTx,
  blockId: string,
  subBlockId: string,
  value: string
) {
  const [row] = await tx
    .select({ subBlocks: workflowBlocks.subBlocks })
    .from(workflowBlocks)
    .where(eq(workflowBlocks.id, blockId))
  const subBlocks = row.subBlocks as Record<string, unknown>
  await tx
    .update(workflowBlocks)
    .set({
      updatedAt: new Date(),
      subBlocks: { ...subBlocks, [subBlockId]: { id: subBlockId, type: 'short-input', value } },
    })
    .where(eq(workflowBlocks.id, blockId))
}

/**
 * Starts `run` on its own connection while `tx` holds a lock it needs, and returns once it is
 * queued behind `tx`. Its outcome is handled from the start: when `tx` commits, the queued apply
 * can fail on its connection before the commit returns on this one, and a rejection nothing has
 * awaited yet fails the run as unhandled. Assert on `outcome` after the transaction.
 */
export async function queueBehind<T>(
  tx: DbOrTx,
  run: () => Promise<T>
): Promise<{ outcome: Promise<T> }> {
  const [self] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
  let settled = false
  const outcome = runOutsideTransactionContext(run)
  const markSettled = () => {
    settled = true
  }
  outcome.then(markSettled, markSettled)
  try {
    await waitForBlocked(Number(self?.pid), () => settled)
  } catch (error) {
    // An apply that failed before queueing reports its own error, not just that it settled.
    if (settled) await outcome
    throw error
  }
  return { outcome }
}

/** Waits until a session is queued behind the holder; throws if the apply settles first. */
function waitForBlocked(holderPid: number, settled: () => boolean): Promise<void> {
  return runOutsideTransactionContext(async () => {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (settled()) throw new Error('The apply finished before reaching the row lock')
      const [row] = await db.execute<{ blocked: number }>(sql`
        SELECT count(*)::int AS blocked FROM pg_stat_activity
        WHERE ${holderPid} = ANY(pg_blocking_pids(pid))`)
      if ((row?.blocked ?? 0) >= 1) return
      await sleep(25)
    }
    throw new Error(`Expected a session blocked behind backend ${holderPid}`)
  })
}

type SubBlockSeed = Record<string, [type: string, value: unknown]>

/**
 * A block state of `type` at the origin with a fresh id, built from `[type, value]` subblock seeds.
 */
export function seedBlock(type: string, name: string, subBlocks: SubBlockSeed = {}): BlockState {
  return {
    id: generateId(),
    type,
    name,
    position: { x: 0, y: 0 },
    subBlocks: Object.fromEntries(
      Object.entries(subBlocks).map(([key, [subType, value]]) => [
        key,
        { id: key, type: subType, value },
      ])
    ) as BlockState['subBlocks'],
    outputs: {},
    enabled: true,
  }
}

/** A workflow whose first block feeds every other block. */
export async function seedGraph(blocks: BlockState[]): Promise<string> {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: `Source apply edge ${workflowId}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const [first, ...rest] = blocks
  const saved = await saveWorkflowToNormalizedTables(workflowId, {
    blocks: Object.fromEntries(blocks.map((block) => [block.id, block])),
    edges: rest.map((block) => ({ id: generateId(), source: first.id, target: block.id })),
    loops: {},
    parallels: {},
  })
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
  return workflowId
}

/** Function code printed inline, so a field written next to `code` stays in `workflow.ts`. */
export function getInlineSource(workflowId: string): Promise<ReadWorkflowSourceResult> {
  return withPermissionGroupScope(() =>
    readWorkflowSource.execute({ principal, input: { workflowId, functionCode: 'inline' } })
  )
}

/** Declares one more block in `workflow.ts`, unwired, under the given lock entry. */
export function withExtraBlock(source: ReadWorkflowSourceResult, lockId: string) {
  const files = edit(
    source.files,
    '  start.to(score)',
    "  const extra = fn('Extra', { code: 'return 2' })\n  start.to(score)"
  )
  const lock = {
    ...source.lock,
    blocks: {
      ...source.lock.blocks,
      extra: { id: lockId, parent: null, ident: 'extra', order: 99 },
    },
  }
  return { files, lock }
}

/** The workflow's stored name. */
export async function storedName(workflowId: string): Promise<string> {
  const [row] = await db
    .select({ name: workflow.name })
    .from(workflow)
    .where(eq(workflow.id, workflowId))
  return row.name
}

/**
 * Holds the workflow row lock, starts the applies outside the holder's transaction, waits until
 * every one is queued behind the holder (their base reads and gates are done), runs the
 * concurrent write under the lock, then releases it. Returns how each apply settled.
 */
export async function raceUnderRowLock(
  workflowId: string,
  start: () => Promise<unknown>[],
  concurrentWrite: (tx: DbOrTx) => Promise<void> = async () => {}
): Promise<PromiseSettledResult<unknown>[]> {
  let outcomes: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve([])
  let settledCount = 0
  await db.transaction(async (tx) => {
    const [self] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    await tx
      .select({ id: workflow.id })
      .from(workflow)
      .where(eq(workflow.id, workflowId))
      .for('update')
    const started = runOutsideTransactionContext(() =>
      start().map((pending) =>
        pending.finally(() => {
          settledCount += 1
        })
      )
    )
    outcomes = Promise.allSettled(started)
    await waitForQueued(Number(self?.pid), started.length, () => settledCount > 0)
    await concurrentWrite(tx)
  })
  return outcomes
}

/**
 * Waits until `count` sessions queue behind the holder; throws if an apply settles first. A
 * second waiter on the same row queues on the first waiter's tuple lock, so Postgres reports it
 * blocked by that waiter, not by the holder: the queue is followed transitively.
 */
function waitForQueued(holderPid: number, count: number, settled: () => boolean): Promise<void> {
  return runOutsideTransactionContext(async () => {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (settled()) throw new Error('An apply finished before reaching the row lock')
      const [row] = await db.execute<{ blocked: number }>(sql`
        WITH RECURSIVE queued(pid) AS (
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND ${holderPid}::int = ANY(pg_blocking_pids(pid))
          UNION
          SELECT activity.pid FROM pg_stat_activity AS activity
          JOIN queued ON queued.pid = ANY(pg_blocking_pids(activity.pid))
          WHERE activity.datname = current_database()
        )
        SELECT count(*)::int AS blocked FROM queued`)
      if ((row?.blocked ?? 0) >= count) return
      await sleep(25)
    }
    throw new Error(`Expected ${count} sessions blocked behind backend ${holderPid}`)
  })
}

/** The rejection reason of a settled outcome, or null when it fulfilled or is missing. */
export function rejection(outcome: PromiseSettledResult<unknown> | undefined): unknown {
  return outcome?.status === 'rejected' ? outcome.reason : null
}
