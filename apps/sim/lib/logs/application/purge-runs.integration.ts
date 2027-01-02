/**
 * Purging run logs against real PostgreSQL, Redis and file storage. Each run's stored values, files,
 * trace, stream and progress come from the writers a live run uses; its rows are inserted directly.
 * It holds a phrase found nowhere else, so "the text is gone" is checked by searching every table,
 * every Redis key and every stored file for it rather than the stores this suite happens to know.
 * Storage failures are real ones: a folder the process may not write to.
 */
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { authMock } from '@sim/testing/mocks/auth.mock'
import { triggerSdkMock, triggerSdkMockFns } from '@sim/testing/mocks/trigger-sdk.mock'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)
vi.mock('@trigger.dev/sdk', () => triggerSdkMock)

import { AuditAction } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  agentMemoryTurn,
  asyncJobs,
  auditLog,
  executionLargeValueDependencies,
  executionLargeValueReferences,
  executionLargeValues,
  idempotencyKey,
  jobExecutionLogs,
  member,
  memory,
  memoryArtifact,
  organization,
  outboxEvent,
  pausedExecutions,
  permissions,
  project,
  resumeQueue,
  tableRowExecutions,
  uploadSession,
  usageLog,
  user,
  userTableDefinitions,
  userTableRows,
  workflow,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { and, eq, inArray, like, lte, or, sql } from 'drizzle-orm'
import type { PurgedRun } from '@/lib/api/contracts/logs'
import { TriggerDevJobQueue } from '@/lib/core/async-jobs/backends/trigger-dev'
import { closeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
import { processOutboxEvents } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import {
  createExecutionEventWriter,
  initializeExecutionStreamMeta,
} from '@/lib/execution/event-buffer'
import {
  addLargeValueReference,
  pruneLargeValueMetadata,
  replaceLargeValueReferenceKeysWithClient,
} from '@/lib/execution/payloads/large-value-metadata'
import { materializeLargeValueRef, storeLargeValue } from '@/lib/execution/payloads/store'
import { purgeRunLogs } from '@/lib/logs/application/purge-runs'
import { setLastStartedBlock } from '@/lib/logs/execution/progress-markers'
import { externalizeExecutionData, TRACE_STORE_REF_KEY } from '@/lib/logs/execution/trace-store'
import { uploadSweepOutboxHandlers } from '@/lib/logs/purge/upload-sweep'
import { UPLOAD_SWEEP_EVENT } from '@/lib/logs/purge/upload-sweep-event'
import { uploadExecutionFile } from '@/lib/uploads/contexts/execution/file-manager'
import { executionFolder } from '@/lib/uploads/contexts/execution/utils'
import { UPLOAD_DIR_SERVER } from '@/lib/uploads/core/setup.server'
import { writeLocalMultipartPart, writeLocalPutObject } from '@/lib/uploads/upload-session/provider'
import { UPLOAD_SESSION_PUT_MAX_BYTES } from '@/lib/uploads/upload-session/service'
import { sanitizeFileKey } from '@/lib/uploads/utils/file'
import { hydrateUserFileWithBase64 } from '@/lib/uploads/utils/user-file-base64.server'
import {
  claimExecutionId,
  isAnyExecutionPurged,
  markExecutionsPurged,
} from '@/lib/workflows/executor/execution-id-claim'
import {
  createPurposeUploadSession,
  reauthorizeUploadPurpose,
} from '@/app/api/files/uploads/purposes'

const HOUR = 60 * 60 * 1000
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []

const organizationId = generateId()
const otherOrganizationId = generateId()
const people = {
  owner: generateId(),
  admin: generateId(),
  /** Admin of the workspace, and only a member of its organization. */
  workspaceAdmin: generateId(),
  /** Admin of the workspace, and of an organization that does not own it. */
  outsideAdmin: generateId(),
}
const workspaceId = generateId()
/** Same organization, and publishes the custom block the runs call. */
const publisherWorkspaceId = generateId()
const personalWorkspaceId = generateId()
const workspaceIds = [workspaceId, publisherWorkspaceId, personalWorkspaceId]

/** Background jobs and run id claims have no workspace to be removed with. */
const jobIds: string[] = []
const seededRunIds: string[] = []

const session = (userId: string): Principal => createSessionPrincipal({ userId })

function check(name: string, run: () => Promise<void>) {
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

async function purge(
  runIds: string[],
  { principal = session(people.admin), workspace = workspaceId } = {}
): Promise<PurgedRun[]> {
  return purgeRunLogs.execute({ principal, input: { workspaceId: workspace, runIds } })
}

async function seedWorkflow(inWorkspace = workspaceId) {
  const id = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id,
    userId: people.owner,
    workspaceId: inWorkspace,
    name: `Purge fixture ${id}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  return id
}

interface SeedRun {
  /** The person's words. Every writer below repeats them. */
  phrase: string
  runId?: string
  workspaceId?: string
  workflowId?: string
  status?: string
  invokerRunId?: string
  childWorkflowId?: string
  endedAt?: Date
}

/** A run as the executor leaves it: archived trace, stored value, file, stream and progress. */
/** Stores a value that `context`'s run built, and returns its key. */
async function storeFor(
  context: { workspaceId: string; workflowId: string; executionId: string; userId: string },
  value: object
): Promise<string> {
  const json = JSON.stringify(value)
  const { key } = await storeLargeValue(value, json, json.length, {
    ...context,
    requireDurable: true,
  })
  if (!key?.startsWith(executionFolder(context)))
    throw new Error(`Expected a value stored for run ${context.executionId}, got ${key}`)
  return key
}

async function seedRun({ phrase, runId = generateId(), status = 'completed', ...run }: SeedRun) {
  seededRunIds.push(runId)
  const inWorkspace = run.workspaceId ?? workspaceId
  const workflowId = run.workflowId ?? (await seedWorkflow(inWorkspace))
  const context = { workspaceId: inWorkspace, workflowId, executionId: runId, userId: people.owner }
  const text = { answer: `${phrase} `.repeat(40) }
  const value = await storeLargeValue(text, JSON.stringify(text), 4096, {
    ...context,
    requireDurable: true,
  })
  const file = await uploadExecutionFile(
    context,
    Buffer.from(phrase),
    `${phrase}.txt`,
    'text/plain',
    people.owner
  )
  await hydrateUserFileWithBase64(file, { ...context, maxBytes: 1024 * 1024 })

  const executionData = await externalizeExecutionData(
    {
      traceSpans: [
        {
          id: 'agent',
          type: 'agent',
          input: { message: phrase },
          output: {
            value,
            ...(run.childWorkflowId ? { childWorkflowId: run.childWorkflowId } : {}),
          },
        },
      ],
      finalOutput: { text: phrase },
      ...(run.invokerRunId
        ? { correlation: { source: 'custom_block', executionId: run.invokerRunId } }
        : {}),
    },
    context,
    { throwOnError: true }
  )
  const snapshotId = generateId()
  await db
    .insert(workflowExecutionSnapshots)
    .values({ id: snapshotId, workflowId, stateHash: snapshotId, stateData: { blocks: {} } })
  const endedAt = run.endedAt ?? new Date(Date.now() - HOUR)
  await db.insert(workflowExecutionLogs).values({
    id: generateId(),
    workflowId,
    workspaceId: inWorkspace,
    executionId: runId,
    stateSnapshotId: snapshotId,
    level: 'info',
    status,
    trigger: run.invokerRunId ? 'custom_block' : 'api',
    startedAt: new Date(endedAt.getTime() - 1000),
    endedAt: status === 'completed' || status === 'cancelled' ? endedAt : null,
    executionData,
    files: [{ ...file, url: '', base64: undefined }],
  })
  await addLargeValueReference({ ...context, source: 'execution_log' }, value.key ?? '')
  await seedLiveCopies(runId, context, phrase)
  return { runId, workflowId, file, value, valueKey: value.key ?? '', context }
}

async function seedLiveCopies(
  streamId: string,
  context: { workspaceId: string; workflowId: string; executionId: string; userId: string },
  phrase: string
) {
  await initializeExecutionStreamMeta(streamId, {
    userId: context.userId,
    workflowId: context.workflowId,
  })
  /** An event value over the threshold is stored as a file, under the id the run streams under. */
  const writer = createExecutionEventWriter(streamId, {
    ...context,
    executionId: streamId,
    valueThresholdBytes: 1024,
  })
  const event = {
    timestamp: new Date().toISOString(),
    executionId: streamId,
    workflowId: context.workflowId,
  }
  await writer.write({
    ...event,
    type: 'stream:chunk',
    data: { blockId: 'agent', chunk: phrase },
  })
  await writer.write({
    ...event,
    type: 'execution:completed',
    data: {
      success: true,
      output: { text: `${phrase} `.repeat(80) },
      duration: 1,
      startTime: event.timestamp,
      endTime: event.timestamp,
    },
  })
  await writer.close()
  await setLastStartedBlock(streamId, {
    blockId: 'agent',
    blockName: phrase,
    blockType: 'agent',
    startedAt: new Date().toISOString(),
  })
}

/** The record of a person's upload of the run's file, whose signed link works for an hour. */
async function seedUpload({ context, file }: Awaited<ReturnType<typeof seedRun>>, phrase: string) {
  await db.insert(uploadSession).values({
    ...context,
    id: generateId(),
    tokenHash: generateId(),
    purpose: 'execution_attachment',
    method: 'put',
    storageContext: 'execution',
    finalKey: file.key,
    storageProvider: 'local',
    fileName: `${phrase}.txt`,
    contentType: 'text/plain',
    fileSize: phrase.length,
    status: 'completed',
    expiresAt: new Date(Date.now() + HOUR),
  })
}

/** What an agent with memory keeps of its turn in a run until the turn is over. */
async function seedAgentTurn(runId: string, workflowId: string, encryptedState: string) {
  const memoryId = generateId()
  await db.insert(memory).values({ id: memoryId, workspaceId, key: memoryId, data: [] })
  await db.insert(agentMemoryTurn).values({
    id: generateId(),
    memoryId,
    workflowId,
    executionId: runId,
    blockId: 'agent',
    nodeId: 'agent',
    executionOrder: 0,
    encryptedState,
  })
}

/** A table cell the run filled, with what it reported there. */
async function seedCell(
  runId: string,
  workflowId: string,
  report: Partial<typeof tableRowExecutions.$inferInsert>,
  inWorkspace = workspaceId
) {
  const [tableId, rowId] = [generateId(), generateId()]
  await db.insert(userTableDefinitions).values({
    id: tableId,
    workspaceId: inWorkspace,
    name: `Leads ${tableId}`,
    createdBy: people.owner,
    schema: { columns: [] },
  })
  await db
    .insert(userTableRows)
    .values({ id: rowId, tableId, workspaceId: inWorkspace, data: {}, position: 0 })
  await db.insert(tableRowExecutions).values({
    tableId,
    rowId,
    groupId: 'group',
    status: 'completed',
    executionId: runId,
    workflowId,
    ...report,
  })
}

/** Stores a file under the older form of key, which had no `execution/` first, with Sim's record of it. */
async function seedOlderFile(key: string, phrase: string) {
  const file = path.join(UPLOAD_DIR_SERVER, sanitizeFileKey(key))
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, phrase)
  await db.insert(workspaceFiles).values({
    id: generateId(),
    key,
    userId: people.owner,
    workspaceId,
    context: 'execution',
    originalName: 'older.txt',
    contentType: 'text/plain',
    sizeBytes: phrase.length,
    uploadedAt: new Date(Date.now() - HOUR),
  })
}

/** The record a paused run leaves, which stays after it resumed. */
async function seedPause(
  runId: string,
  workflowId: string,
  phrase: string,
  status = 'fully_resumed'
): Promise<string> {
  const id = generateId()
  await db.insert(pausedExecutions).values({
    id,
    workflowId,
    executionId: runId,
    executionSnapshot: { snapshot: phrase },
    pausePoints: { point: phrase },
    totalPauseCount: 1,
    status,
  })
  return id
}

/** Every table with a row that holds `phrase` in any column. */
async function tablesHolding(phrase: string): Promise<string[]> {
  const tables = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
  )
  expect(tables.length).toBeGreaterThan(100)
  const held: string[] = []
  for (const { tablename } of tables) {
    const rows = await db.execute(
      sql`SELECT 1 FROM ${sql.identifier(tablename)} AS t WHERE t::text LIKE ${`%${phrase}%`} LIMIT 1`
    )
    if ([...rows].length > 0) held.push(tablename)
  }
  return held
}

/** Runs the sweeps of a purge that are due within `hours`, as if that long had passed. */
async function sweepUploadsDueWithin(hours: number, runId: string): Promise<void> {
  const due = and(
    like(sql`${outboxEvent.payload}::text`, `%${runId}%`),
    eq(outboxEvent.status, 'pending'),
    lte(outboxEvent.availableAt, new Date(Date.now() + hours * HOUR))
  )
  const queued = await db.select().from(outboxEvent).where(due)
  expect(queued).not.toEqual([])
  for (const { availableAt } of queued)
    expect(availableAt.getTime()).toBeGreaterThan(Date.now() + HOUR)
  await db
    .update(outboxEvent)
    .set({ availableAt: new Date(0) })
    .where(due)
  await processOutboxEvents([
    { events: [UPLOAD_SWEEP_EVENT], load: async () => uploadSweepOutboxHandlers },
  ])
}

/** Where the files of the fixture workspaces' runs are. Keys once had no `execution/` first. */
const fileRoots = () =>
  workspaceIds.flatMap((id) => [
    path.join(UPLOAD_DIR_SERVER, 'execution', id),
    path.join(UPLOAD_DIR_SERVER, id),
  ])

/** Every stored file of the fixture workspaces that holds `phrase`, in its bytes or its path. */
async function storedFilesHolding(phrase: string): Promise<string[]> {
  const held: string[] = []
  for (const root of fileRoots()) {
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const file = path.join(entry.parentPath, entry.name)
      if (file.includes(phrase) || (await readFile(file, 'utf8')).includes(phrase)) held.push(file)
    }
  }
  return held
}

async function redisKeysNaming(id: string): Promise<string[]> {
  const keys: string[] = []
  for await (const page of getRedisClient().scanStream({ match: `*${id}*`, count: 1000 }))
    keys.push(...(page as string[]))
  return keys
}

async function runExists(runId: string): Promise<boolean> {
  const rows = await db
    .select({ id: workflowExecutionLogs.id })
    .from(workflowExecutionLogs)
    .where(eq(workflowExecutionLogs.executionId, runId))
  return rows.length > 0
}

const purgeEntries = (inWorkspace = workspaceId) =>
  db
    .select()
    .from(auditLog)
    .where(
      sql`${auditLog.workspaceId} = ${inWorkspace} AND ${auditLog.action} = ${AuditAction.WORKFLOW_RUN_LOGS_PURGED}`
    )
    .orderBy(auditLog.createdAt)

/** Waits until one query of this suite's database is held up by a lock. */
const waitForBlockedQuery = () =>
  vi.waitFor(async () => {
    const waiting = await db.execute(
      sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
    )
    expect([...waiting]).not.toHaveLength(0)
  })

/** Purges runs, makes `change` while the purge waits for a row `hold` locked, then lets it go on. */
async function purgeDuring(
  runs: { runId: string } | { runId: string }[],
  hold: (tx: DbTransaction) => Promise<unknown>,
  change?: () => Promise<unknown>
): Promise<PromiseSettledResult<PurgedRun[]>> {
  let settled: Promise<PromiseSettledResult<PurgedRun[]>[]> | undefined
  await db.transaction(async (tx) => {
    await hold(tx)
    await runOutsideTransactionContext(async () => {
      settled = Promise.allSettled([purge([runs].flat().map(({ runId }) => runId))])
      await waitForBlockedQuery()
      await change?.()
    })
  })
  const [outcome] = (await settled) ?? []
  return outcome
}

/** Stops a purge once it has settled what to delete, and before it deletes the run's files. */
const holdFiles =
  ({ file }: Awaited<ReturnType<typeof seedRun>>) =>
  (tx: DbTransaction) =>
    tx.select().from(workspaceFiles).where(eq(workspaceFiles.key, file.key)).for('update')

const newPhrase = () => `secretwords${generateShortId(10).replace(/[^A-Za-z0-9]/g, 'x')}`

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    Object.values(people).map((id) => ({
      id,
      name: 'Purge fixture',
      email: `${id}@purge-runs.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values([
    { id: organizationId, name: 'Purge fixture', slug: organizationId },
    { id: otherOrganizationId, name: 'Another organization', slug: otherOrganizationId },
  ])
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: people.owner, role: 'owner' },
    { id: generateId(), organizationId, userId: people.admin, role: 'admin' },
    { id: generateId(), organizationId, userId: people.workspaceAdmin, role: 'member' },
    {
      id: generateId(),
      organizationId: otherOrganizationId,
      userId: people.outsideAdmin,
      role: 'admin',
    },
  ])
  await insertWorkspaceFixture(
    db,
    workspaceIds.map((id) => ({
      id,
      name: 'Purge fixture',
      ownerId: people.owner,
      billedAccountUserId: people.owner,
      organizationId: id === personalWorkspaceId ? null : organizationId,
      workspaceMode: id === personalWorkspaceId ? ('personal' as const) : ('organization' as const),
    }))
  )
  await db.insert(permissions).values(
    [
      ...[people.owner, people.workspaceAdmin, people.outsideAdmin].map(
        (userId) => [userId, workspaceId] as const
      ),
      [people.owner, personalWorkspaceId] as const,
    ].map(([userId, entityId]) => ({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId,
      permissionType: 'admin' as const,
    }))
  )
})

afterAll(async () => {
  await db.delete(asyncJobs).where(inArray(asyncJobs.id, jobIds))
  await db
    .delete(idempotencyKey)
    .where(or(...seededRunIds.map((runId) => like(idempotencyKey.key, `%:${runId}`))))
  await db.delete(auditLog).where(inArray(auditLog.workspaceId, workspaceIds))
  await db
    .delete(outboxEvent)
    .where(
      or(...workspaceIds.map((id) => like(sql`${outboxEvent.payload}::text`, `%execution/${id}/%`)))
    )
  await db
    .delete(workflowExecutionLogs)
    .where(inArray(workflowExecutionLogs.workspaceId, workspaceIds))
  await db
    .delete(workflowExecutionSnapshots)
    .where(
      inArray(
        workflowExecutionSnapshots.workflowId,
        db
          .select({ id: workflow.id })
          .from(workflow)
          .where(inArray(workflow.workspaceId, workspaceIds))
      )
    )
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  for (const root of fileRoots()) await rm(root, { recursive: true, force: true })
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
  await db.delete(user).where(inArray(user.id, Object.values(people)))
  await closeRedisConnection()
  const reportPath = process.env.PURGE_RUN_LOGS_REPORT_PATH ?? 'test-results/purge-run-logs.json'
  await mkdir(path.dirname(reportPath), { recursive: true })
  await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
})

describe('Purging run logs', () => {
  check('removes the text of a run and its children from every store', async () => {
    const phrase = newPhrase()
    const childWorkflowId = await seedWorkflow()
    const run = await seedRun({ phrase, childWorkflowId })
    const { runId, workflowId } = run
    /** A child workflow runs under its parent's run id and stores files under its own workflow. */
    const childContext = { ...run.context, workflowId: childWorkflowId }
    await uploadExecutionFile(
      childContext,
      Buffer.from(phrase),
      `child-${phrase}.txt`,
      'text/plain',
      people.owner
    )
    const customBlockRun = await seedRun({
      phrase,
      workspaceId: publisherWorkspaceId,
      invokerRunId: runId,
      endedAt: new Date(Date.now() - HOUR - 200),
    })

    const resumedRunId = generateId()
    const pausedId = await seedPause(runId, workflowId, phrase)
    await db.insert(resumeQueue).values({
      id: generateId(),
      pausedExecutionId: pausedId,
      parentExecutionId: runId,
      newExecutionId: resumedRunId,
      contextId: generateId(),
      resumeInput: { reply: phrase },
      status: 'completed',
    })
    await seedLiveCopies(resumedRunId, run.context, phrase)

    await seedCell(runId, workflowId, {
      error: phrase,
      blockErrors: { agent: phrase },
      enrichmentDetails: { note: phrase } as never,
    })
    const schedule = { type: 'schedule-execution', payload: { executionId: runId } }
    const correlation = { executionId: runId }
    /** One job for each place a job can name its run. */
    const jobs = [
      schedule,
      { type: 'workflow-execution', payload: { executionId: runId, input: phrase } },
      { type: 'workflow-execution', payload: { correlation, input: phrase } },
      { type: 'workflow-execution', payload: { input: phrase }, metadata: { executionId: runId } },
      { type: 'workflow-execution', payload: { input: phrase }, metadata: { correlation } },
      { type: 'resume-execution', payload: { parentExecutionId: runId, input: phrase } },
      { type: 'resume-execution', payload: { resumeExecutionId: runId, input: phrase } },
    ].map((job) => ({
      ...job,
      id: generateId(),
      status: 'completed',
      completedAt: new Date(Date.now() - HOUR + 1000),
      output: { text: phrase },
      error: phrase,
    }))
    jobIds.push(...jobs.map((job) => job.id))
    await db.insert(asyncJobs).values(jobs)
    await seedAgentTurn(runId, childWorkflowId, phrase)
    await seedUpload(run, phrase)
    const chargeId = generateId()
    await db.insert(usageLog).values({
      id: chargeId,
      userId: people.owner,
      category: 'model',
      source: 'workflow',
      description: 'gpt-5',
      cost: '0.01',
      workspaceId,
      workflowId,
      executionId: runId,
    })

    /** The search finds the text where each writer put it, so finding none below means something. */
    expect(await tablesHolding(phrase)).toEqual([
      'agent_memory_turn',
      'async_jobs',
      'paused_executions',
      'resume_queue',
      'table_row_executions',
      'upload_session',
      'workflow_execution_logs',
      'workspace_files',
    ])
    expect(await storedFilesHolding(phrase)).toHaveLength(10)
    const liveKeys = await Promise.all(
      [runId, resumedRunId, customBlockRun.runId].map(redisKeysNaming)
    )
    expect(liveKeys.map((keys) => keys.length > 3)).toEqual([true, true, true])

    expect(await purge([runId])).toEqual([
      { runId, outcome: 'purged', message: null, customBlockRunCount: 1, keptValueCount: 0 },
    ])

    expect(await tablesHolding(phrase)).toEqual([])
    expect(await storedFilesHolding(phrase)).toEqual([])
    for (const id of [runId, resumedRunId, customBlockRun.runId])
      expect(await redisKeysNaming(id)).toEqual([])
    expect(await runExists(runId)).toBe(false)
    expect(await runExists(customBlockRun.runId)).toBe(false)
    /** Only these still name the run, by its id. */
    expect(await tablesHolding(runId)).toEqual([
      'agent_memory_turn',
      'async_jobs',
      'audit_log',
      'execution_large_value_dependencies',
      'execution_large_values',
      'idempotency_key',
      'outbox_event',
      'table_row_executions',
      'usage_log',
    ])
    expect(await tablesHolding(resumedRunId)).toEqual(['execution_large_values', 'idempotency_key'])
    /** Schedule recovery still needs the schedule's own job. */
    const jobsLeft = await db
      .select({ type: asyncJobs.type })
      .from(asyncJobs)
      .where(
        inArray(
          asyncJobs.id,
          jobs.map((job) => job.id)
        )
      )
    expect(jobsLeft).toEqual([{ type: schedule.type }])

    const charges = await db.select().from(usageLog).where(eq(usageLog.id, chargeId))
    expect(charges).toMatchObject([{ executionId: runId, cost: '0.01' }])
    const [cell] = await db
      .select()
      .from(tableRowExecutions)
      .where(eq(tableRowExecutions.executionId, runId))
    expect(cell).toMatchObject({ status: 'completed', error: null, blockErrors: {} })

    for (const [inWorkspace, purgedRunId] of [
      [workspaceId, runId],
      [publisherWorkspaceId, customBlockRun.runId],
    ]) {
      const entry = (await purgeEntries(inWorkspace)).at(-1)
      expect(entry).toMatchObject({
        actorId: people.admin,
        resourceId: inWorkspace,
        description: 'Permanently purged 1 run log',
        metadata: {
          organizationId,
          purgedRunCount: 1,
          purgedRunIds: [purgedRunId],
          unfinishedRunCount: 0,
          unfinishedRunIds: [],
        },
      })
    }
  })

  check('refuses everyone but an owner or admin of the owning organization', async () => {
    const run = await seedRun({ phrase: newPhrase() })
    const personalRun = await seedRun({ phrase: newPhrase(), workspaceId: personalWorkspaceId })
    const refusal = { detailCode: 'ORGANIZATION_ADMIN_REQUIRED' }

    await expect(
      purge([run.runId], { principal: session(people.workspaceAdmin) })
    ).rejects.toMatchObject(refusal)
    await expect(
      purge([run.runId], { principal: session(people.outsideAdmin) })
    ).rejects.toMatchObject(refusal)
    await expect(
      purge([personalRun.runId], {
        principal: session(people.owner),
        workspace: personalWorkspaceId,
      })
    ).rejects.toMatchObject(refusal)
    await expect(
      purge([run.runId], {
        principal: createWorkspaceApiKeyPrincipal({ workspaceId }),
      })
    ).rejects.toMatchObject({ detailCode: 'WORKSPACE_KEY_OPERATION_NOT_PERMITTED' })

    for (const { runId, file } of [run, personalRun]) {
      expect(await runExists(runId)).toBe(true)
      expect(await readFile(path.join(UPLOAD_DIR_SERVER, file.key), 'utf8')).not.toBe('')
    }
    expect(await purge([run.runId], { principal: session(people.owner) })).toMatchObject([
      { outcome: 'purged' },
    ])
  })

  check('keeps a stored value while a run outside the purge uses it', async () => {
    const phrase = newPhrase()
    const first = await seedRun({ phrase })
    const { workflowId } = first
    const turnPhrase = newPhrase()
    const second = await seedRun({ phrase: newPhrase(), workflowId })
    const third = await seedRun({ phrase: newPhrase(), workflowId })
    for (const { runId, context } of [second, third]) {
      await addLargeValueReference({ ...context, source: 'execution_log' }, first.valueKey)
      await seedAgentTurn(runId, workflowId, turnPhrase)
    }
    const stored = () => readFile(path.join(UPLOAD_DIR_SERVER, first.valueKey), 'utf8')

    expect(await purge([first.runId])).toMatchObject([{ outcome: 'purged', keptValueCount: 1 }])
    expect(await stored()).toContain(phrase)
    expect(
      await db
        .select({ deletedAt: executionLargeValues.deletedAt })
        .from(executionLargeValues)
        .where(eq(executionLargeValues.key, first.valueKey))
    ).toEqual([{ deletedAt: null }])
    expect(await storedFilesHolding(phrase)).toEqual([path.join(UPLOAD_DIR_SERVER, first.valueKey)])
    expect(await tablesHolding(turnPhrase)).toEqual(['agent_memory_turn'])

    /** The same when the log had expired: the value stays readable, so the record of its file stays. */
    const expired = await seedRun({ phrase: newPhrase(), workflowId })
    await addLargeValueReference({ ...second.context, source: 'execution_log' }, expired.valueKey)
    await db
      .delete(workflowExecutionLogs)
      .where(eq(workflowExecutionLogs.executionId, expired.runId))
    const expiredFiles = () =>
      db
        .select({ key: workspaceFiles.key })
        .from(workspaceFiles)
        .where(inArray(workspaceFiles.key, [expired.valueKey, expired.file.key]))
    expect(await purge([expired.runId])).toMatchObject([{ outcome: 'purged', keptValueCount: 1 }])
    expect(await expiredFiles()).toEqual([{ key: expired.valueKey }])

    /** The last two users go in one request, so neither keeps the value for the other. */
    expect(await purge([second.runId, third.runId])).toMatchObject([
      { outcome: 'purged', keptValueCount: 0 },
      { outcome: 'purged', keptValueCount: 0 },
    ])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await tablesHolding(turnPhrase)).toEqual([])
    expect(await expiredFiles()).toEqual([])
  })

  check('deletes a value kept for agent memory once that memory is gone', async () => {
    const phrase = newPhrase()
    const { runId, valueKey } = await seedRun({ phrase })
    const memoryId = generateId()
    await db.insert(memory).values({ id: memoryId, workspaceId, key: memoryId, data: [] })
    await db.insert(memoryArtifact).values({ memoryId, key: valueKey })

    expect(await purge([runId])).toMatchObject([{ outcome: 'purged', keptValueCount: 1 }])
    expect(await storedFilesHolding(phrase)).toEqual([path.join(UPLOAD_DIR_SERVER, valueKey)])
    await db.delete(memory).where(eq(memory.id, memoryId))
    expect(await purge([runId])).toMatchObject([{ outcome: 'purged', keptValueCount: 0 }])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await purge([runId])).toMatchObject([{ outcome: 'not_found' }])
  })

  check('deletes a file that its upload link writes again after the purge', async () => {
    const phrase = newPhrase()
    const run = await seedRun({ phrase })
    await seedUpload(run, phrase)
    expect(await purge([run.runId])).toMatchObject([{ outcome: 'purged' }])

    const stored = path.join(UPLOAD_DIR_SERVER, run.file.key)
    /** The second time is a transfer that began before the link expired and ended after its sweep. */
    for (const hours of [2, 25]) {
      await mkdir(path.dirname(stored), { recursive: true })
      await writeFile(stored, phrase)
      await sweepUploadsDueWithin(hours, run.runId)
      expect(await storedFilesHolding(phrase)).toEqual([])
    }
    expect(await tablesHolding(phrase)).toEqual([])
  })

  check('deletes what an upload still unfinished at the purge stored or stores later', async () => {
    const phrase = newPhrase()
    const { runId, context } = await seedRun({ phrase })
    const start = (size: number) =>
      createPurposeUploadSession(
        session(people.owner),
        {
          ...context,
          purpose: 'execution_attachment',
          name: `${phrase}.txt`,
          contentType: 'text/plain',
          size,
        },
        'http://localhost'
      )
    const single = await start(phrase.length)
    const inParts = await start(UPLOAD_SESSION_PUT_MAX_BYTES + 1)
    const body = () => new Blob([phrase]).stream()
    await writeLocalMultipartPart({
      uploadId: inParts.id,
      partNumber: 1,
      body: body(),
      expectedSize: phrase.length,
    })
    const partFiles = async () =>
      (await readdir(UPLOAD_DIR_SERVER, { recursive: true })).filter(
        (file) => file.includes(inParts.id) && file.endsWith('.part')
      )
    expect(await partFiles()).toHaveLength(1)

    /** A request that is finishing the upload holds its lease, so the purge can't claim it yet. */
    const setLease = (lease: { id: string; expiresAt: Date } | null) =>
      db
        .update(uploadSession)
        .set({
          processingLeaseId: lease?.id ?? null,
          processingLeaseExpiresAt: lease?.expiresAt ?? null,
        })
        .where(eq(uploadSession.id, inParts.id))
    /** The link stored other bytes than were declared, which no completion would accept. */
    const stored = path.join(UPLOAD_DIR_SERVER, single.finalKey)
    await mkdir(path.dirname(stored), { recursive: true })
    await writeFile(stored, phrase + phrase)

    await setLease({ id: generateId(), expiresAt: new Date(Date.now() + HOUR) })
    expect(await purge([runId])).toMatchObject([{ outcome: 'failed' }])
    expect(await runExists(runId)).toBe(true)
    await setLease(null)
    expect(await purge([runId])).toMatchObject([{ outcome: 'purged' }])
    expect(await partFiles()).toEqual([])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await tablesHolding(phrase)).toEqual([])

    await writeLocalPutObject({
      uploadId: single.id,
      key: single.finalKey,
      body: body(),
      expectedSize: phrase.length,
      contentType: 'text/plain',
      metadata: {},
    })
    expect(await storedFilesHolding(phrase)).not.toEqual([])
    await sweepUploadsDueWithin(2, runId)
    expect(await storedFilesHolding(phrase)).toEqual([])
  })

  check('refuses to start or finish an upload for a purged run', async () => {
    const { runId, workflowId } = await seedRun({ phrase: newPhrase() })
    const start = () =>
      createPurposeUploadSession(
        session(people.owner),
        {
          purpose: 'execution_attachment',
          workspaceId,
          workflowId,
          executionId: runId,
          name: 'late.txt',
          contentType: 'text/plain',
          size: 4,
        },
        'http://localhost'
      )
    const unfinished = await start()
    await reauthorizeUploadPurpose(people.owner, unfinished)
    expect(await purge([runId])).toMatchObject([{ outcome: 'purged' }])

    const refusal = { code: 'conflict', message: 'The logs of this run were purged' }
    await expect(reauthorizeUploadPurpose(people.owner, unfinished)).rejects.toMatchObject(refusal)
    await expect(start()).rejects.toMatchObject(refusal)
  })

  check('refuses an upload that starts while the purge of its run begins', async () => {
    const { runId, context } = await seedRun({ phrase: newPhrase() })
    let started: Promise<unknown> | undefined
    await db.transaction(async (tx) => {
      /** Lets the upload find the run unpurged, and holds it back from recording its session. */
      await tx.execute(sql`LOCK TABLE ${uploadSession} IN SHARE MODE`)
      await runOutsideTransactionContext(async () => {
        started = createPurposeUploadSession(
          session(people.owner),
          {
            ...context,
            purpose: 'execution_attachment',
            name: 'late.txt',
            contentType: 'text/plain',
            size: 4,
          },
          'http://localhost'
        ).catch((error) => error)
        await waitForBlockedQuery()
        await markExecutionsPurged(db, [runId], 'purging')
      })
    })
    expect(await started).toMatchObject({
      code: 'conflict',
      message: 'The logs of this run were purged',
    })
    const sessions = await db
      .select({ status: uploadSession.status })
      .from(uploadSession)
      .where(eq(uploadSession.executionId, runId))
    expect(sessions).toEqual([{ status: 'aborted' }])
  })

  check('never deletes a stored value that another run takes up during the purge', async () => {
    const phrase = newPhrase()
    const run = await seedRun({ phrase })
    const reader = await seedRun({ phrase: newPhrase() })
    const read = () =>
      materializeLargeValueRef(run.value, {
        ...reader.context,
        largeValueExecutionIds: [run.runId],
      })
    const holdValue = (tx: DbTransaction) =>
      tx
        .select()
        .from(executionLargeValues)
        .where(eq(executionLargeValues.key, run.valueKey))
        .for('share')
    const held = await purgeDuring(run, holdValue, read)

    expect(held).toMatchObject({ value: [{ outcome: 'purged', keptValueCount: 1 }] })
    expect(await read()).toEqual({ answer: expect.stringContaining(phrase) })
    expect(await readFile(path.join(UPLOAD_DIR_SERVER, run.valueKey), 'utf8')).toContain(phrase)

    /** Once the purge has settled that nothing uses a value, a new reader is told it is gone. */
    const doomed = await seedRun({ phrase: newPhrase() })
    const readDoomed = () =>
      materializeLargeValueRef(doomed.value, {
        ...reader.context,
        largeValueExecutionIds: [doomed.runId],
      })
    let late: unknown = 'not read'
    let builtKey: string | undefined
    const wrapper = { wrapped: doomed.value }
    const settled = await purgeDuring(doomed, holdFiles(doomed), async () => {
      await replaceLargeValueReferenceKeysWithClient(
        db,
        { ...reader.context, source: 'paused_snapshot' },
        [doomed.valueKey]
      )
      builtKey = await storeFor(reader.context, wrapper)
      late = await readDoomed()
    })
    expect(settled).toMatchObject({ value: [{ outcome: 'purged', keptValueCount: 0 }] })
    expect(late).toBeUndefined()
    /** Nor afterwards, though this process stored the value and still has it in memory. */
    expect(await readDoomed()).toBeUndefined()
    if (!builtKey) throw new Error('The value was not stored during the purge')
    expect(
      await db
        .select()
        .from(executionLargeValueReferences)
        .where(eq(executionLargeValueReferences.key, doomed.valueKey))
    ).toEqual([])
    expect(
      await db
        .select()
        .from(executionLargeValueDependencies)
        .where(eq(executionLargeValueDependencies.parentKey, builtKey))
    ).toEqual([])

    /** A run that passes a value on without reading it records the use when its log is completed. */
    const passedOn = await seedRun({ phrase: newPhrase() })
    const completed = await purgeDuring(passedOn, (tx) =>
      replaceLargeValueReferenceKeysWithClient(tx, { ...reader.context, source: 'execution_log' }, [
        passedOn.valueKey,
      ])
    )
    expect(completed).toMatchObject({ value: [{ outcome: 'purged', keptValueCount: 1 }] })
  })

  check(
    'keeps a value in use that has no record of its own, and a value of another workspace',
    async () => {
      const [direct, nested] = [
        await seedRun({ phrase: newPhrase() }),
        await seedRun({ phrase: newPhrase() }),
      ]
      const user = await seedRun({ phrase: newPhrase() })
      /** One value the other run's log names, and one only reachable through a value built from it. */
      const wrapper = { wrapped: nested.value }
      const builtKey = await storeFor(user.context, wrapper)
      for (const key of [direct.valueKey, builtKey])
        await addLargeValueReference({ ...user.context, source: 'execution_log' }, key)
      const unrecorded = [direct.valueKey, nested.valueKey]
      await db.delete(executionLargeValues).where(inArray(executionLargeValues.key, unrecorded))
      /** Nothing uses this one any more, but it is for its own workspace to delete. */
      const foreign = await seedRun({ phrase: newPhrase(), workspaceId: publisherWorkspaceId })
      await addLargeValueReference({ ...direct.context, source: 'execution_log' }, foreign.valueKey)
      await db
        .delete(workflowExecutionLogs)
        .where(eq(workflowExecutionLogs.executionId, foreign.runId))

      expect(await purge([direct.runId, nested.runId])).toMatchObject([
        { outcome: 'purged', keptValueCount: 1 },
        { outcome: 'purged', keptValueCount: 1 },
      ])
      for (const key of [...unrecorded, foreign.valueKey])
        expect(await readFile(path.join(UPLOAD_DIR_SERVER, key), 'utf8')).toContain('secretwords')
    }
  )

  check('keeps the log when its purger stops being an administrator meanwhile', async () => {
    const run = await seedRun({ phrase: newPhrase() })
    const setRole = (role: string) =>
      db.update(member).set({ role }).where(eq(member.userId, people.admin))
    try {
      const settled = await purgeDuring(run, holdFiles(run), () => setRole('member'))
      expect(settled).toMatchObject({
        status: 'rejected',
        reason: { detailCode: 'ORGANIZATION_ADMIN_REQUIRED' },
      })
    } finally {
      await setRole('admin')
    }
    expect(await runExists(run.runId)).toBe(true)
    expect((await purgeEntries()).at(-1)).toMatchObject({
      actorId: people.admin,
      metadata: { purgedRunIds: [], unfinishedRunIds: [run.runId] },
    })
  })

  check('locks its purger and workspaces in the order that changes of access do', async () => {
    const run = await seedRun({ phrase: newPhrase() })
    let access: DbTransaction | undefined
    const settled = await purgeDuring(
      run,
      (tx) => {
        access = tx
        return tx.select().from(member).where(eq(member.userId, people.admin)).for('update')
      },
      async () =>
        access
          ?.select({ id: workspace.id })
          .from(workspace)
          .where(eq(workspace.id, workspaceId))
          .for('update')
    )
    expect(settled).toMatchObject({ status: 'fulfilled', value: [{ outcome: 'purged' }] })
  })

  check('keeps the log when a workspace leaves the organization meanwhile', async () => {
    const run = await seedRun({ phrase: newPhrase() })
    const caller = await seedRun({ phrase: newPhrase() })
    const customBlockRun = await seedRun({
      phrase: newPhrase(),
      workspaceId: publisherWorkspaceId,
      invokerRunId: caller.runId,
    })
    const destinationId = generateId()
    await db.insert(project).values({
      id: destinationId,
      name: 'Purge fixture',
      ownerId: people.owner,
      organizationId: otherOrganizationId,
    })
    async function purgeWhileMoving(movedId: string, target: typeof run) {
      const [origin] = await db
        .select({ organizationId: workspace.organizationId, projectId: workspace.projectId })
        .from(workspace)
        .where(eq(workspace.id, movedId))
      const place = (at: typeof origin) =>
        db.update(workspace).set(at).where(eq(workspace.id, movedId))
      try {
        return await purgeDuring(target, holdFiles(target), () =>
          place({ organizationId: otherOrganizationId, projectId: destinationId })
        )
      } finally {
        await place(origin)
      }
    }
    try {
      expect(await purgeWhileMoving(publisherWorkspaceId, caller)).toMatchObject({
        status: 'fulfilled',
        value: [{ outcome: 'failed', message: expect.stringContaining('changed') }],
      })
      expect(await purgeWhileMoving(workspaceId, run)).toMatchObject({
        status: 'rejected',
        reason: { detailCode: 'ORGANIZATION_ADMIN_REQUIRED' },
      })
    } finally {
      await db.delete(project).where(eq(project.id, destinationId))
    }
    for (const { runId } of [run, caller, customBlockRun]) expect(await runExists(runId)).toBe(true)
  })

  check('keeps the log of a run that is under way again by the time it would go', async () => {
    const changes: ((runId: string, workflowId: string) => Promise<unknown>)[] = [
      (runId) =>
        db
          .update(workflowExecutionLogs)
          .set({ status: 'running' })
          .where(eq(workflowExecutionLogs.executionId, runId)),
      (runId, workflowId) => seedPause(runId, workflowId, 'waiting', 'paused'),
    ]
    for (const change of changes) {
      const run = await seedRun({ phrase: newPhrase() })
      const settled = await purgeDuring(run, holdFiles(run), () =>
        change(run.runId, run.workflowId)
      )
      expect(settled).toMatchObject({
        status: 'fulfilled',
        value: [{ outcome: 'failed', message: expect.stringContaining('changed') }],
      })
      expect(await runExists(run.runId)).toBe(true)
    }
  })

  check('keeps a run whose files could not be deleted, and finishes it on a retry', async () => {
    const phrase = newPhrase()
    const childWorkflowId = await seedWorkflow()
    const stuck = await seedRun({ phrase, childWorkflowId })
    const childFile = await uploadExecutionFile(
      { ...stuck.context, workflowId: childWorkflowId },
      Buffer.from(phrase),
      'child.txt',
      'text/plain',
      people.owner
    )
    /** Values of expired runs, which only the run being purged still uses. */
    const earlier = [await seedRun({ phrase: newPhrase() }), await seedRun({ phrase: newPhrase() })]
    for (const { runId, valueKey } of earlier) {
      await addLargeValueReference({ ...stuck.context, source: 'execution_log' }, valueKey)
      await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.executionId, runId))
    }
    /** Two more, used only inside another value: one the run stored, and one it uses of an expired run. */
    const nested = [await seedRun({ phrase: newPhrase() }), await seedRun({ phrase: newPhrase() })]
    const builder = await seedRun({ phrase: newPhrase() })
    const text = `${phrase} `.repeat(40)
    await storeFor(stuck.context, { inner: nested[0].value, text })
    /** And one of its own, stored for a workflow that nothing but the value's record names. */
    const unnamedKey = await storeFor(
      { ...stuck.context, workflowId: await seedWorkflow() },
      { unnamed: text }
    )
    const used = [
      await storeFor(builder.context, { inner: nested[1].value, text }),
      await storeFor(builder.context, { text }),
    ]
    for (const key of used)
      await addLargeValueReference({ ...stuck.context, source: 'execution_log' }, key)
    await db.delete(workflowExecutionLogs).where(
      inArray(
        workflowExecutionLogs.executionId,
        [...nested, builder].map((run) => run.runId)
      )
    )
    const earlierKeys = [...[...earlier, ...nested].map((run) => run.valueKey), ...used]
    const other = await seedRun({ phrase: newPhrase() })
    const folders = [childFile.key, unnamedKey, ...earlierKeys].map((key) =>
      path.dirname(path.join(UPLOAD_DIR_SERVER, key))
    )

    for (const folder of folders) await chmod(folder, 0o555)
    try {
      expect(await purge([stuck.runId, other.runId])).toMatchObject([
        { runId: stuck.runId, outcome: 'failed', message: expect.stringContaining('again') },
        { runId: other.runId, outcome: 'purged' },
      ])
    } finally {
      for (const folder of folders) await chmod(folder, 0o755)
    }
    expect(await runExists(stuck.runId)).toBe(true)
    /** Should nobody retry, cleanup finds a deleted value's leftover object through this row. */
    expect(
      await db.select().from(workspaceFiles).where(inArray(workspaceFiles.key, earlierKeys))
    ).toHaveLength(6)
    /** The run recorded its use of this one before the purge, and its object is still stored. */
    expect(
      await materializeLargeValueRef(earlier[0].value, {
        ...stuck.context,
        largeValueExecutionIds: [earlier[0].runId],
      })
    ).toBeUndefined()
    /** Cleanup may run before anyone retries, and must leave the retry a way to find them. */
    await pruneLargeValueMetadata({
      workspaceIds: [workspaceId],
      tombstonesDeletedBefore: new Date(Date.now() + HOUR),
    })
    expect((await purgeEntries()).at(-1)).toMatchObject({
      description: 'Permanently purged 1 run log, and could not finish 1',
      metadata: { purgedRunIds: [other.runId], unfinishedRunIds: [stuck.runId] },
    })

    expect(await purge([stuck.runId])).toMatchObject([{ outcome: 'purged' }])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await tablesHolding(phrase)).toEqual([])
    for (const key of earlierKeys)
      await expect(readFile(path.join(UPLOAD_DIR_SERVER, key))).rejects.toMatchObject({
        code: 'ENOENT',
      })
  })

  check('keeps every part of a value that another run takes up between two batches', async () => {
    const run = await seedRun({ phrase: newPhrase() })
    const reader = await seedRun({ phrase: newPhrase() })
    const parts = Array.from({ length: 501 }, () =>
      run.valueKey.replace(/lv_[^.]+/, `lv_${generateShortId(12)}`)
    )
    await db.insert(executionLargeValues).values(
      parts.map((key) => ({
        key,
        workspaceId,
        workflowId: run.workflowId,
        ownerExecutionId: run.runId,
        size: 1,
      }))
    )
    const wrapper = { inner: run.value, text: 'text '.repeat(40) }
    const builtKey = await storeFor(run.context, wrapper)

    const settled = await purgeDuring(
      run,
      (tx) =>
        tx
          .select()
          .from(executionLargeValues)
          .where(eq(executionLargeValues.key, builtKey))
          .for('key share'),
      () => addLargeValueReference({ ...reader.context, source: 'execution_log' }, builtKey)
    )
    expect(settled).toMatchObject({ value: [{ outcome: 'purged', keptValueCount: 2 }] })
    for (const key of [builtKey, run.valueKey])
      expect((await readFile(path.join(UPLOAD_DIR_SERVER, key))).length).toBeGreaterThan(0)
  })

  check('keeps every part of a value that two purged runs share and another takes up', async () => {
    for (const builtBy of ['a purged run', 'an expired run']) {
      /** Values are locked in the order of their keys, so a purge stops before it locks the part. */
      const [builder, other, first] = [
        await seedRun({ phrase: newPhrase() }),
        await seedRun({ phrase: newPhrase() }),
        await seedRun({ phrase: newPhrase() }),
      ].sort((a, b) => compareStrings(a.valueKey, b.valueKey))
      const reader = await seedRun({ phrase: newPhrase() })
      const wrapper = { inner: first.value, text: 'text '.repeat(40) }
      const builtKey = await storeFor(builder.context, wrapper)
      let second = builder
      if (builtBy === 'an expired run') {
        second = other
        await addLargeValueReference({ ...second.context, source: 'execution_log' }, builtKey)
        await db
          .delete(workflowExecutionLogs)
          .where(eq(workflowExecutionLogs.executionId, builder.runId))
      }

      const settled = await purgeDuring(
        [first, second],
        (tx) =>
          tx
            .select()
            .from(executionLargeValues)
            .where(eq(executionLargeValues.key, builtKey))
            .for('key share'),
        async () => {
          /** Time for the first run to delete what it stored, if it does not wait for the second. */
          await sleep(300)
          await addLargeValueReference({ ...reader.context, source: 'execution_log' }, builtKey)
        }
      )
      expect(settled, builtBy).toMatchObject({
        value: [
          { outcome: 'purged', keptValueCount: 1 },
          { outcome: 'purged', keptValueCount: 2 },
        ],
      })
      for (const key of [builtKey, first.valueKey])
        expect((await readFile(path.join(UPLOAD_DIR_SERVER, key))).length).toBeGreaterThan(0)
    }
  })

  check('finds the custom block runs of runs that are months apart', async () => {
    const pairs = []
    for (const endedAt of [new Date(Date.now() - HOUR), new Date(Date.now() - 2000 * HOUR)]) {
      const invoker = await seedRun({ phrase: newPhrase(), endedAt })
      const started = await seedRun({
        phrase: newPhrase(),
        workspaceId: publisherWorkspaceId,
        invokerRunId: invoker.runId,
        endedAt,
      })
      pairs.push({ invoker, started })
    }
    expect(await purge(pairs.map(({ invoker }) => invoker.runId))).toMatchObject([
      { outcome: 'purged', customBlockRunCount: 1 },
      { outcome: 'purged', customBlockRunCount: 1 },
    ])
    for (const { started } of pairs) expect(await runExists(started.runId)).toBe(false)
  })

  check('refuses a run that has not finished, and one that started such a run', async () => {
    const running = await seedRun({ phrase: newPhrase(), status: 'running' })
    const paused = await seedRun({ phrase: newPhrase(), status: 'paused' })
    await db.insert(pausedExecutions).values({
      id: generateId(),
      workflowId: paused.workflowId,
      executionId: paused.runId,
      executionSnapshot: {},
      pausePoints: {},
      totalPauseCount: 1,
      status: 'paused',
    })
    const justCancelled = await seedRun({
      phrase: newPhrase(),
      status: 'cancelled',
      endedAt: new Date(),
    })
    const justFinished = await seedRun({ phrase: newPhrase(), endedAt: new Date() })
    const saving = await seedRun({ phrase: newPhrase() })
    const savingJobId = generateId()
    jobIds.push(savingJobId)
    await db.insert(asyncJobs).values({
      id: savingJobId,
      type: 'workflow-execution',
      payload: { executionId: saving.runId },
      status: 'processing',
    })
    const parent = await seedRun({ phrase: newPhrase() })
    await seedRun({
      phrase: newPhrase(),
      workspaceId: publisherWorkspaceId,
      invokerRunId: parent.runId,
      status: 'running',
    })
    const runs = [running, paused, justCancelled, justFinished, saving, parent]
    const before = await purgeEntries()

    const results = await purge(runs.map((run) => run.runId))

    expect(results.map((result) => result.outcome)).toEqual(runs.map(() => 'refused'))
    expect(results.map((result) => result.message)).toEqual([
      expect.stringContaining('in progress'),
      expect.stringContaining('paused'),
      expect.stringContaining('moments ago'),
      expect.stringContaining('moments ago'),
      expect.stringContaining('moments ago'),
      expect.stringContaining('custom block run'),
    ])
    for (const run of runs) {
      expect(await runExists(run.runId)).toBe(true)
      expect(await readFile(path.join(UPLOAD_DIR_SERVER, run.file.key), 'utf8')).not.toBe('')
    }
    expect(await purgeEntries()).toEqual(before)
  })

  check('answers for a purged run and for a run of another workspace alike', async () => {
    const purged = await seedRun({ phrase: newPhrase() })
    const elsewhere = await seedRun({ phrase: newPhrase(), workspaceId: publisherWorkspaceId })
    await purge([purged.runId])
    const before = await purgeEntries()

    expect(await purge([purged.runId, elsewhere.runId])).toMatchObject([
      { runId: purged.runId, outcome: 'not_found' },
      { runId: elsewhere.runId, outcome: 'not_found' },
    ])
    expect(await runExists(elsewhere.runId)).toBe(true)
    expect(await purgeEntries()).toEqual(before)
  })

  check('removes what an expired run left behind and the runs it started', async () => {
    const phrase = newPhrase()
    const childWorkflowId = await seedWorkflow()
    const run = await seedRun({ phrase, childWorkflowId })
    const childFile = await uploadExecutionFile(
      { ...run.context, workflowId: childWorkflowId },
      Buffer.from(phrase),
      'child.txt',
      'text/plain',
      people.owner
    )
    /** The publishing workspace can keep its logs longer than the one that ran the block. */
    const customBlockRun = await seedRun({
      phrase,
      workspaceId: publisherWorkspaceId,
      invokerRunId: run.runId,
    })
    const jobId = generateId()
    jobIds.push(jobId)
    await db.insert(asyncJobs).values({
      id: jobId,
      type: 'workflow-execution',
      payload: { executionId: run.runId, input: phrase },
      status: 'completed',
      completedAt: new Date(Date.now() - HOUR),
      output: { text: phrase },
    })
    await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.executionId, run.runId))

    const [childFolder, startedFolder] = [childFile.key, customBlockRun.file.key].map((key) =>
      path.dirname(path.join(UPLOAD_DIR_SERVER, key))
    )
    for (const folder of [childFolder, startedFolder]) await chmod(folder, 0o555)
    try {
      /** Only the trace names the child, so a purge that fails on the child's file must keep it. */
      expect(await purge([run.runId])).toMatchObject([{ outcome: 'failed' }])
      await chmod(childFolder, 0o755)
      /** Nor may the expired run be forgotten while a run it started still has to be finished. */
      expect(await purge([run.runId])).toMatchObject([{ outcome: 'failed' }])
      const left = await storedFilesHolding(phrase)
      expect(left.filter((file) => file.includes(run.runId))).toEqual([])
      expect(left).not.toEqual([])
    } finally {
      for (const folder of [childFolder, startedFolder]) await chmod(folder, 0o755)
    }

    expect(await purge([run.runId])).toMatchObject([{ outcome: 'purged', customBlockRunCount: 1 }])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await tablesHolding(phrase)).toEqual([])
    expect(await runExists(customBlockRun.runId)).toBe(false)
    expect(await purge([run.runId])).toMatchObject([{ outcome: 'not_found' }])
  })

  check('tells apart runs whose ids name the same folder on a local disk', async () => {
    const [phrase, otherPhrase, valuePhrase] = [newPhrase(), newPhrase(), newPhrase()]
    const workflowId = await seedWorkflow()
    const childWorkflowId = await seedWorkflow()
    const id = generateId()
    const dotted = await seedRun({ phrase, runId: `${id}.1`, workflowId, childWorkflowId })
    const other = await seedRun({ phrase: otherPhrase, runId: `${id}_1`, workflowId })
    /** Only the folder leads to a child's file, and its key is not the path it is stored at. */
    await uploadExecutionFile(
      { ...dotted.context, workflowId: childWorkflowId },
      Buffer.from(phrase),
      'child.txt',
      'text/plain',
      people.owner
    )
    const text = { answer: `${valuePhrase} `.repeat(40) }
    const shared = await storeLargeValue(text, JSON.stringify(text), 4096, {
      ...dotted.context,
      requireDurable: true,
    })
    await addLargeValueReference({ ...other.context, source: 'execution_log' }, shared.key ?? '')
    await seedOlderFile([workspaceId, workflowId, dotted.runId, 'mine.txt'].join('/'), phrase)
    await seedOlderFile([workspaceId, workflowId, other.runId, 'theirs.txt'].join('/'), otherPhrase)
    const otherFiles = await storedFilesHolding(otherPhrase)
    expect(otherFiles).not.toEqual([])

    const folder = path.join(
      UPLOAD_DIR_SERVER,
      'execution',
      workspaceId,
      childWorkflowId,
      `${id}_1`
    )
    const [childFolder] = await readdir(folder)
    await chmod(path.join(folder, childFolder), 0o555)
    try {
      expect(await purge([dotted.runId])).toMatchObject([{ outcome: 'failed' }])
    } finally {
      await chmod(path.join(folder, childFolder), 0o755)
    }
    expect(await purge([dotted.runId])).toMatchObject([{ outcome: 'purged', keptValueCount: 1 }])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await tablesHolding(phrase)).toEqual([])
    expect(await storedFilesHolding(valuePhrase)).toHaveLength(1)
    expect(await storedFilesHolding(otherPhrase)).toEqual(otherFiles)

    /** An object with no record could be either run's, so it is neither deleted nor called purged. */
    const unrecorded = path.join(
      UPLOAD_DIR_SERVER,
      'execution',
      workspaceId,
      workflowId,
      `${id}_1`,
      'unrecorded.txt'
    )
    const third = await seedRun({ phrase: newPhrase(), runId: `${id}:1`, workflowId })
    await writeFile(unrecorded, otherPhrase)
    expect(await purge([other.runId])).toMatchObject([{ outcome: 'failed' }])
    expect(await readFile(unrecorded, 'utf8')).toBe(otherPhrase)
    expect(await purge([third.runId])).toMatchObject([{ outcome: 'failed' }])
    await rm(unrecorded)
    expect(await purge([other.runId, third.runId])).toMatchObject([
      { outcome: 'purged' },
      { outcome: 'purged' },
    ])
    expect(await storedFilesHolding(otherPhrase)).toEqual([])
    expect(await storedFilesHolding(valuePhrase)).toEqual([])
  })

  check('never deletes what another workspace stored under the same run id', async () => {
    /** A local disk matches the files of the second kind of ID to their records, not to folders. */
    for (const runId of [generateId(), `${generateId()}.1`]) {
      const phrase = newPhrase()
      const run = await seedRun({ phrase: newPhrase(), runId })
      const theirs = {
        workspaceId: publisherWorkspaceId,
        workflowId: await seedWorkflow(publisherWorkspaceId),
        executionId: run.runId,
      }
      const store = (name: string) =>
        uploadExecutionFile(theirs, Buffer.from(phrase), name, 'text/plain', people.owner)
      const keys = [
        (await store('listed.txt')).key,
        (await store('beside.txt')).key,
        [theirs.workspaceId, theirs.workflowId, run.runId, 'older.txt'].join('/'),
      ]
      const pathOf = (key: string) => path.join(UPLOAD_DIR_SERVER, sanitizeFileKey(key))
      const older = pathOf(keys[2])
      await mkdir(path.dirname(older), { recursive: true })
      await writeFile(older, phrase)
      const upload = await createPurposeUploadSession(
        session(people.owner),
        {
          ...theirs,
          purpose: 'execution_attachment',
          name: 'unfinished.txt',
          contentType: 'text/plain',
          size: phrase.length,
        },
        'http://localhost'
      )
      /** The log lists every file a caller names in the run's input, whoever stored it. */
      await db
        .update(workflowExecutionLogs)
        .set({ files: [keys[0], keys[2]].map((key) => ({ key, name: 'file.txt' })) })
        .where(eq(workflowExecutionLogs.executionId, run.runId))

      try {
        expect(await purge([run.runId])).toMatchObject([{ outcome: 'purged' }])
        for (const key of keys) expect(await readFile(pathOf(key), 'utf8')).toBe(phrase)
        expect(
          await db.select().from(workspaceFiles).where(inArray(workspaceFiles.key, keys))
        ).toHaveLength(2)
        expect(
          await db
            .select({ status: uploadSession.status })
            .from(uploadSession)
            .where(eq(uploadSession.id, upload.id))
        ).toEqual([{ status: 'uploading' }])
      } finally {
        await rm(path.join(UPLOAD_DIR_SERVER, theirs.workspaceId), { recursive: true, force: true })
      }
    }
  })

  check('deletes what a run stored before its workflow moved to this workspace', async () => {
    const childWorkflowId = await seedWorkflow()
    const run = await seedRun({ phrase: newPhrase(), childWorkflowId })
    const leftWorkspaceId = generateId()
    const keyFor = (workflowId: string, name: string) =>
      ['execution', leftWorkspaceId, workflowId, run.runId, name].join('/')
    const recorded = [
      keyFor(run.workflowId, 'own.txt'),
      /** Its workflow is gone, so only the record of the file ties the folder to this workspace. */
      keyFor(generateId(), 'removed.txt'),
    ]
    const unrecorded = [
      keyFor(run.workflowId, 'beside.txt'),
      keyFor(childWorkflowId, 'child.txt'),
      recorded[1].replace('removed.txt', 'beside.txt'),
    ]
    for (const key of [...recorded, ...unrecorded]) {
      await mkdir(path.dirname(path.join(UPLOAD_DIR_SERVER, key)), { recursive: true })
      await writeFile(path.join(UPLOAD_DIR_SERVER, key), 'text')
    }
    await db.insert(workspaceFiles).values(
      recorded.map((key) => ({
        id: generateId(),
        key,
        userId: people.owner,
        workspaceId,
        context: 'execution',
        originalName: 'file.txt',
        contentType: 'text/plain',
        sizeBytes: 4,
      }))
    )
    await db
      .update(workflowExecutionLogs)
      .set({ files: recorded.map((key) => ({ key, name: 'file.txt' })) })
      .where(eq(workflowExecutionLogs.executionId, run.runId))

    expect(await purge([run.runId])).toMatchObject([{ outcome: 'purged' }])
    for (const key of [...recorded, ...unrecorded])
      await expect(readFile(path.join(UPLOAD_DIR_SERVER, key)), key).rejects.toMatchObject({
        code: 'ENOENT',
      })
    expect(
      await db.select().from(workspaceFiles).where(inArray(workspaceFiles.key, recorded))
    ).toEqual([])

    /** Here only the trace, whose record is missing too, still points to the other folder. */
    const traced = await seedRun({ phrase: newPhrase() })
    const [log] = await db
      .select({ executionData: workflowExecutionLogs.executionData })
      .from(workflowExecutionLogs)
      .where(eq(workflowExecutionLogs.executionId, traced.runId))
    const executionData = toRecord(log.executionData)
    const ref = toRecord(executionData[TRACE_STORE_REF_KEY])
    const key = String(ref.key)
    const movedKey = key.replace(workspaceId, leftWorkspaceId)
    await mkdir(path.dirname(path.join(UPLOAD_DIR_SERVER, movedKey)), { recursive: true })
    await rename(path.join(UPLOAD_DIR_SERVER, key), path.join(UPLOAD_DIR_SERVER, movedKey))
    await db.delete(executionLargeValues).where(eq(executionLargeValues.key, key))
    await db.delete(workspaceFiles).where(eq(workspaceFiles.key, key))
    await db
      .update(workflowExecutionLogs)
      .set({
        files: [],
        executionData: { ...executionData, [TRACE_STORE_REF_KEY]: { ...ref, key: movedKey } },
      })
      .where(eq(workflowExecutionLogs.executionId, traced.runId))
    expect(await purge([traced.runId])).toMatchObject([{ outcome: 'purged' }])
    await expect(readFile(path.join(UPLOAD_DIR_SERVER, movedKey))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  check('deletes files stored under the older form of key, with or without the log', async () => {
    const phrase = newPhrase()
    const run = await seedRun({ phrase })
    const listed = {
      older: [workspaceId, run.workflowId, run.runId, 'older.txt'].join('/'),
      /** Callers can list a key of their own making, which must not reach what is not the run's. */
      foreign: ['workspace', workspaceId, run.runId, 'foreign.txt'].join('/'),
      sibling: [workspaceId, run.workflowId, generateId(), 'sibling.txt'].join('/'),
    }
    const folders = [workspaceId, `workspace/${workspaceId}`]
    const pathOf = (key: string) => path.join(UPLOAD_DIR_SERVER, key)
    try {
      for (const key of Object.values(listed)) {
        await mkdir(path.dirname(pathOf(key)), { recursive: true })
        await writeFile(pathOf(key), phrase)
      }
      await db
        .update(workflowExecutionLogs)
        .set({
          files: [
            ...Object.values(listed),
            /** Names no object, and storage refuses it, which must not keep the run from being purged. */
            ['execution', workspaceId, run.workflowId, run.runId, '..'].join('/'),
          ].map((key) => ({ key, name: 'file.txt' })),
        })
        .where(eq(workflowExecutionLogs.executionId, run.runId))

      expect(await purge([run.runId])).toMatchObject([{ outcome: 'purged' }])
      await expect(readFile(pathOf(listed.older))).rejects.toMatchObject({ code: 'ENOENT' })
      for (const key of [listed.foreign, listed.sibling])
        expect(await readFile(pathOf(key), 'utf8')).toBe(phrase)

      /** One whose log has expired, and whose workflow has moved here since it ran. */
      const expired = {
        runId: generateId(),
        workspaceFolder: generateId(),
      }
      const expiredKey = [expired.workspaceFolder, run.workflowId, expired.runId, 'a.txt'].join('/')
      folders.push(expired.workspaceFolder)
      await seedOlderFile(expiredKey, phrase)
      /** Nothing names these two, so only their folders lead to them. */
      const unlisted = await seedRun({ phrase: newPhrase() })
      const unnamed = [
        path.join(path.dirname(pathOf(expiredKey)), 'unnamed.txt'),
        pathOf([workspaceId, unlisted.workflowId, unlisted.runId, 'unnamed.txt'].join('/')),
      ]
      for (const file of unnamed) {
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, phrase)
      }
      expect(await purge([expired.runId, unlisted.runId])).toMatchObject([
        { outcome: 'purged' },
        { outcome: 'purged' },
      ])
      for (const file of [pathOf(expiredKey), ...unnamed])
        await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(
        await db.select().from(workspaceFiles).where(eq(workspaceFiles.key, expiredKey))
      ).toEqual([])
    } finally {
      for (const folder of folders) await rm(pathOf(folder), { recursive: true, force: true })
    }
  })

  check('removes an expired run of which only its files are left, also on a retry', async () => {
    const phrase = newPhrase()
    const runId = generateId()
    seededRunIds.push(runId)
    const workflowId = await seedWorkflow()
    await seedAgentTurn(runId, workflowId, phrase)
    const file = await uploadExecutionFile(
      { workspaceId, workflowId, executionId: runId },
      Buffer.from(phrase),
      `${phrase}.txt`,
      'text/plain',
      people.owner
    )
    const customBlockRun = await seedRun({
      phrase,
      workspaceId: publisherWorkspaceId,
      invokerRunId: runId,
    })
    /** The second attempt deletes the run's own file, and must still leave a way back to the rest. */
    const folders = [file.key, customBlockRun.file.key].map((key) =>
      path.dirname(path.join(UPLOAD_DIR_SERVER, key))
    )
    for (const folder of folders) await chmod(folder, 0o555)
    try {
      for (const folder of folders) {
        expect(await purge([runId])).toMatchObject([{ outcome: 'failed' }])
        await chmod(folder, 0o755)
      }
    } finally {
      for (const folder of folders) await chmod(folder, 0o755)
    }
    expect(await purge([runId])).toMatchObject([{ outcome: 'purged', customBlockRunCount: 1 }])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await tablesHolding(phrase)).toEqual([])
    expect(await purge([runId])).toMatchObject([{ outcome: 'not_found' }])
  })

  check('removes an expired run of which only agent state is left, also on a retry', async () => {
    const [phrase, otherPhrase] = [newPhrase(), newPhrase()]
    const [runId, elsewhere] = [generateId(), generateId()]
    seededRunIds.push(runId, elsewhere)
    await seedAgentTurn(runId, await seedWorkflow(), phrase)
    await seedAgentTurn(elsewhere, await seedWorkflow(publisherWorkspaceId), otherPhrase)
    const customBlockRun = await seedRun({
      phrase,
      workspaceId: publisherWorkspaceId,
      invokerRunId: runId,
    })

    /** The first attempt clears the state, and must still leave a way back to the run it started. */
    const folder = path.dirname(path.join(UPLOAD_DIR_SERVER, customBlockRun.file.key))
    await chmod(folder, 0o555)
    try {
      expect(await purge([runId, elsewhere])).toMatchObject([
        { outcome: 'failed' },
        { outcome: 'not_found' },
      ])
      expect(await tablesHolding(phrase)).not.toContain('agent_memory_turn')
    } finally {
      await chmod(folder, 0o755)
    }
    expect(await purge([runId])).toMatchObject([{ outcome: 'purged', customBlockRunCount: 1 }])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await tablesHolding(phrase)).toEqual([])
    expect(await tablesHolding(otherPhrase)).toEqual(['agent_memory_turn'])
    expect(await purge([runId])).toMatchObject([{ outcome: 'not_found' }])
  })

  check('removes what an expired run reported on table cells', async () => {
    const [phrase, otherPhrase] = [newPhrase(), newPhrase()]
    const workflowId = await seedWorkflow()
    const expired: string[] = []
    for (const report of [
      { error: phrase },
      { blockErrors: { agent: phrase } },
      { enrichmentDetails: { note: phrase } as never },
    ]) {
      const runId = generateId()
      await seedCell(runId, workflowId, report)
      expired.push(runId)
    }
    const [silent, elsewhere] = [generateId(), generateId()]
    await seedCell(silent, workflowId, {})
    await seedCell(elsewhere, workflowId, { error: otherPhrase }, publisherWorkspaceId)
    seededRunIds.push(...expired, silent, elsewhere)

    expect((await purge([...expired, silent, elsewhere])).map((run) => run.outcome)).toEqual([
      'purged',
      'purged',
      'purged',
      'not_found',
      'not_found',
    ])
    expect(await tablesHolding(phrase)).toEqual([])
    expect(await tablesHolding(otherPhrase)).toEqual(['table_row_executions'])
    expect((await purge(expired)).map((run) => run.outcome)).toEqual(expired.map(() => 'not_found'))
  })

  check('removes the pause record of an expired run, and only through the run itself', async () => {
    const phrase = newPhrase()
    const [runId, resumedRunId, neverResumed, elsewhere] = Array.from({ length: 4 }, generateId)
    seededRunIds.push(runId, resumedRunId, neverResumed, elsewhere)
    const workflowId = await seedWorkflow()
    const pausedExecutionId = await seedPause(runId, workflowId, phrase)
    await db.insert(resumeQueue).values({
      id: generateId(),
      pausedExecutionId,
      parentExecutionId: runId,
      newExecutionId: resumedRunId,
      contextId: generateId(),
      status: 'completed',
    })
    const resumed = { workspaceId, workflowId, executionId: resumedRunId, userId: people.owner }
    await seedLiveCopies(resumedRunId, resumed, phrase)
    await seedAgentTurn(resumedRunId, workflowId, phrase)
    await seedCell(resumedRunId, workflowId, { error: phrase })
    await seedPause(neverResumed, workflowId, phrase)
    await uploadExecutionFile(
      { ...resumed, executionId: neverResumed },
      Buffer.from(phrase),
      'answer.txt',
      'text/plain',
      people.owner
    )
    const otherPhrase = newPhrase()
    const resumedElsewhere = generateId()
    await db.insert(resumeQueue).values({
      id: generateId(),
      pausedExecutionId: await seedPause(
        elsewhere,
        await seedWorkflow(publisherWorkspaceId),
        otherPhrase
      ),
      parentExecutionId: elsewhere,
      newExecutionId: resumedElsewhere,
      contextId: generateId(),
      status: 'completed',
    })

    expect(await purge([resumedRunId, elsewhere, resumedElsewhere])).toMatchObject([
      { runId: resumedRunId, outcome: 'refused', message: expect.stringContaining(runId) },
      { runId: elsewhere, outcome: 'not_found' },
      { runId: resumedElsewhere, outcome: 'not_found' },
    ])
    expect(await tablesHolding(otherPhrase)).toEqual(['paused_executions'])
    expect(await storedFilesHolding(phrase)).toHaveLength(2)

    expect(await purge([runId, neverResumed])).toMatchObject([
      { outcome: 'purged' },
      { outcome: 'purged' },
    ])
    expect(await tablesHolding(phrase)).toEqual([])
    expect(await storedFilesHolding(phrase)).toEqual([])
    expect(await purge([runId, resumedRunId])).toMatchObject([
      { outcome: 'not_found' },
      { outcome: 'not_found' },
    ])
  })

  check('stops serving what Trigger.dev still holds of a purged run', async () => {
    const phrase = newPhrase()
    const run = await seedRun({ phrase })
    const other = await seedRun({ phrase: newPhrase() })
    const trigger = (taskIdentifier: string, payload: object) => ({
      id: `run_${generateId()}`,
      taskIdentifier,
      payload,
      status: 'COMPLETED',
      output: { output: phrase },
      createdAt: new Date(),
      finishedAt: new Date(),
    })
    const { runId } = run
    /** A run started through the API claims its id first, and a scheduled one does not. */
    await claimExecutionId(runId)
    const held = [
      trigger('workflow-execution', { executionId: runId }),
      trigger('webhook-execution', { correlation: { executionId: runId } }),
      trigger('resume-execution', { parentExecutionId: runId, resumeExecutionId: generateId() }),
      trigger('schedule-execution', { executionId: runId }),
      {
        ...trigger('schedule-execution', { executionId: runId }),
        status: 'FAILED',
        output: undefined,
        error: { message: phrase },
      },
      trigger('workflow-execution', { executionId: other.runId }),
    ]
    triggerSdkMockFns.mockRunsRetrieve.mockImplementation(async (id) =>
      held.find((job) => job.id === id)
    )
    const queue = new TriggerDevJobQueue()
    const read = () => Promise.all(held.map(({ id }) => queue.getJob(id)))
    const served = { status: 'completed', output: { output: phrase } }
    const failed = { status: 'failed', error: phrase }
    expect(await read()).toMatchObject([served, served, served, served, failed, served])

    expect(await purge([runId])).toMatchObject([{ outcome: 'purged' }])

    const [workflowJob, webhookJob, resumeJob, scheduleJob, failedScheduleJob, otherJob] =
      await read()
    expect([workflowJob, webhookJob, resumeJob]).toEqual([null, null, null])
    /** Schedule recovery still needs to see how the schedule's job ended. */
    expect(scheduleJob).toMatchObject({ status: 'completed', output: undefined })
    expect(failedScheduleJob).toMatchObject({ status: 'failed', error: undefined })
    expect(otherJob).toMatchObject(served)
  })

  check('records who purged when the rows could not be deleted afterwards', async () => {
    const run = await seedRun({ phrase: newPhrase() })
    await db.execute(sql`CREATE FUNCTION refuse_purge() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'refused by the database'; END $$`)
    await db.execute(sql`CREATE TRIGGER refuse_purge BEFORE DELETE ON ${workflowExecutionLogs}
      FOR EACH ROW EXECUTE FUNCTION refuse_purge()`)
    try {
      await expect(purge([run.runId])).rejects.toMatchObject({
        cause: { message: 'refused by the database' },
      })
    } finally {
      await db.execute(sql`DROP FUNCTION refuse_purge CASCADE`)
    }

    expect(await runExists(run.runId)).toBe(true)
    expect((await purgeEntries()).at(-1)).toMatchObject({
      actorId: people.admin,
      metadata: { purgedRunIds: [], unfinishedRunIds: [run.runId] },
    })
    /** Its content is gone, so what Trigger.dev still holds of it must not be served meanwhile. */
    expect(await isAnyExecutionPurged([run.runId])).toBe(true)
  })

  check('removes a job run and refuses one that is still running', async () => {
    const phrase = newPhrase()
    const jobRun = (status: string) => ({
      id: generateId(),
      workspaceId,
      executionId: generateId(),
      level: 'info',
      status,
      trigger: 'schedule',
      startedAt: new Date(Date.now() - HOUR),
      endedAt: status === 'running' ? null : new Date(Date.now() - HOUR + 1000),
      executionData: { finalOutput: phrase },
      summary: phrase,
    })
    const [finished, running, restarted] = ['completed', 'running', 'completed'].map(jobRun)
    seededRunIds.push(finished.executionId, running.executionId, restarted.executionId)
    await db.insert(jobExecutionLogs).values([finished, running, restarted])

    expect(await purge([finished.executionId, running.executionId])).toMatchObject([
      { outcome: 'purged' },
      { outcome: 'refused' },
    ])
    const settled = await purgeDuring({ runId: restarted.executionId }, (tx) =>
      tx
        .update(jobExecutionLogs)
        .set({ status: 'running' })
        .where(eq(jobExecutionLogs.id, restarted.id))
    )
    expect(settled).toMatchObject({ status: 'fulfilled', value: [{ outcome: 'failed' }] })
    const left = await db
      .select({ runId: jobExecutionLogs.executionId })
      .from(jobExecutionLogs)
      .where(eq(jobExecutionLogs.workspaceId, workspaceId))
    expect(new Set(left.map(({ runId }) => runId))).toEqual(
      new Set([running.executionId, restarted.executionId])
    )
  })
})
