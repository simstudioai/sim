/**
 * A deployed run that pauses at a human-in-the-loop block, executed in-process against real
 * PostgreSQL: the pause's reviewer content is stored and read back with the run's resolved
 * secret redacted, and the run detail withholds that content on the same terms as the run's
 * output, while the pause's input fields stay readable. The workspace's paused-run list shows
 * each point on exactly the same terms. A run whose resumed execution failed reads failed, not
 * paused, once no point is left to resume.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  pausedExecutions,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  resumeQueue,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
  workspaceEnvironment,
} from '@sim/db/schema'
import { insertAccessGrantFixture } from '@sim/db/testing/access-grant-fixtures'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { encryptSecret } from '@/lib/core/security/encryption'
import { executeWorkflowOperation } from '@/lib/workflows/application/execute-workflow'
import { listPausedRuns } from '@/lib/workflows/application/list-paused-runs'
import { readPausedWorkflowExecution } from '@/lib/workflows/application/read-paused-workflow-execution'
import { readWorkflowRun } from '@/lib/workflows/application/read-workflow-run'
import { listWorkflowExecutions } from '@/lib/workflows/executor/execution-queries'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import type { PausePoint } from '@/executor/types'

const organizationId = generateId()
const ownerId = generateId()
const restrictedId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const owner = createSessionPrincipal({ userId: ownerId, sessionId: generateId() })
const restricted = createSessionPrincipal({ userId: restrictedId, sessionId: generateId() })
const SECRET = `resolved-secret-${generateId()}`

const deployedState = {
  blocks: {
    start: {
      id: 'start',
      type: 'start_trigger',
      name: 'Start',
      enabled: true,
      position: { x: 0, y: 0 },
      outputs: {},
      subBlocks: {},
    },
    approval: {
      id: 'approval',
      type: 'human_in_the_loop',
      name: 'Approval',
      enabled: true,
      position: { x: 300, y: 0 },
      outputs: {},
      subBlocks: {
        builderData: {
          id: 'builderData',
          type: 'response-format',
          value: [
            { id: 'summary', name: 'summary', type: 'string', value: 'Token is {{API_KEY}}' },
          ],
        },
        inputFormat: {
          id: 'inputFormat',
          type: 'input-format',
          value: [
            { id: 'approved', name: 'approved', type: 'boolean', required: true },
            { id: 'note', name: 'note', type: 'string', value: 'Looks fine' },
            { id: 'token', name: 'token', type: 'string', value: '{{API_KEY}}' },
          ],
        },
      },
    },
  },
  edges: [{ id: 'start-approval', source: 'start', target: 'approval' }],
  loops: {},
  parallels: {},
  variables: {},
}

async function pausedRun(): Promise<string> {
  const result = await executeWorkflowOperation.execute({
    principal: owner,
    input: {
      workflowId,
      requestId: generateId(),
      input: {},
      mode: 'sync',
      requestHeaders: new Headers(),
    },
  })
  expect(result).toMatchObject({ ok: true, status: 'paused' })
  if (!result.ok || !('status' in result)) throw new Error('Expected a settled sync run')
  const { executionId } = result
  await vi.waitFor(
    async () => {
      const [row] = await db
        .select({ id: pausedExecutions.id })
        .from(pausedExecutions)
        .where(eq(pausedExecutions.executionId, executionId))
      if (!row) throw new Error('Pause not yet published')
    },
    { timeout: 20_000, interval: 250 }
  )
  return executionId
}

function readRun(
  principal: typeof owner,
  runId: string,
  { includeOutput }: { includeOutput: boolean }
) {
  return readWorkflowRun.execute({
    principal,
    input: { workflowId, runId, includeOutput, selectedOutputs: [] },
  })
}

const REDACTED_DISPLAY = {
  responseStructure: [{ name: 'summary', type: 'string', value: 'Token is {{API_KEY}}' }],
}
const INPUT_FIELDS = [
  { name: 'approved', label: 'approved', type: 'boolean', required: true },
  { name: 'note', label: 'note', type: 'string', required: false },
  { name: 'token', label: 'token', type: 'string', required: false },
]

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [ownerId, restrictedId].map((id) => ({
      id,
      name: 'Paused run fixture',
      email: `${id}@paused-run.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    name: 'Paused run fixture',
    slug: organizationId,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(member).values(
    [ownerId, restrictedId].map((userId) => ({
      id: generateId(),
      userId,
      organizationId,
      role: userId === ownerId ? 'owner' : 'member',
      createdAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Paused run fixture',
    ownerId,
    billedAccountUserId: ownerId,
    organizationId,
    workspaceMode: 'organization',
  })
  await db.insert(permissions).values([
    {
      id: generateId(),
      userId: ownerId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    },
    {
      id: generateId(),
      userId: restrictedId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'read',
    },
  ])
  const restrictedGroupId = generateId()
  await db.insert(permissionGroup).values([
    {
      id: generateId(),
      organizationId,
      name: 'Everyone',
      createdBy: ownerId,
      isDefault: true,
      config: {},
    },
    {
      id: restrictedGroupId,
      organizationId,
      name: 'No execution data',
      createdBy: ownerId,
      config: { hideTraceSpans: true },
    },
  ])
  await db.insert(permissionGroupWorkspace).values({
    id: generateId(),
    permissionGroupId: restrictedGroupId,
    workspaceId,
    organizationId,
  })
  await insertAccessGrantFixture(db, {
    organizationId,
    userIds: [ownerId],
    itemKeys: ['feature:hideTraceSpans'],
  })
  await db.insert(workspaceEnvironment).values({
    id: generateId(),
    workspaceId,
    variables: { API_KEY: (await encryptSecret(SECRET)).encrypted },
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Paused run fixture',
    isDeployed: true,
    deployedAt: now,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(workflowDeploymentVersion).values({
    id: generateId(),
    workflowId,
    version: 1,
    state: deployedState,
    isActive: true,
  })
})

afterAll(async () => {
  await db.delete(pausedExecutions).where(eq(pausedExecutions.workflowId, workflowId))
  await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.workflowId, workflowId))
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [ownerId, restrictedId]))
  await db.$client.end()
})

describe('a deployed run paused at a human-in-the-loop block', () => {
  it('stores and returns its reviewer content with the resolved secret redacted', async () => {
    const runId = await pausedRun()

    const [row] = await db
      .select({ pausePoints: pausedExecutions.pausePoints })
      .from(pausedExecutions)
      .where(eq(pausedExecutions.executionId, runId))
    const [stored] = Object.values(row.pausePoints as Record<string, PausePoint>)
    expect(stored).toMatchObject({
      displayScrubbed: true,
      display: REDACTED_DISPLAY,
      inputFields: INPUT_FIELDS,
    })

    const run = await readRun(owner, runId, { includeOutput: true })
    expect(run.pausePoints).toEqual([
      expect.objectContaining({
        blockId: 'approval',
        blockName: 'Approval',
        kind: 'human',
        display: REDACTED_DISPLAY,
        inputFields: INPUT_FIELDS,
      }),
    ])
    expect(JSON.stringify(run)).not.toContain(SECRET)
  })

  it('gives the resume page its redacted content and literal defaults, never a resolved default', async () => {
    const runId = await pausedRun()

    const view = await readPausedWorkflowExecution.execute({
      principal: owner,
      input: { workflowId, executionId: runId },
    })
    const context = await PauseResumeManager.getPauseContextDetail({
      workflowId,
      executionId: runId,
      contextId: 'approval',
    })

    expect(context?.pausePoint.response).toEqual({
      data: {
        ...REDACTED_DISPLAY,
        operation: 'human',
        inputFormat: [
          INPUT_FIELDS[0],
          { ...INPUT_FIELDS[1], value: 'Looks fine' },
          INPUT_FIELDS[2],
        ],
      },
    })
    expect(JSON.stringify(view)).not.toContain(SECRET)
    expect(JSON.stringify(context)).not.toContain(SECRET)
  })

  it('withholds reviewer content unless output was asked for, keeping the input fields', async () => {
    const runId = await pausedRun()

    const run = await readRun(owner, runId, { includeOutput: false })
    expect(run.pausePoints).toEqual([
      expect.objectContaining({ display: null, inputFields: INPUT_FIELDS }),
    ])
  })

  it('withholds reviewer content and resolved input fields from a viewer whose group hides execution data', async () => {
    const runId = await pausedRun()

    const run = await readRun(restricted, runId, { includeOutput: true })
    expect(run.pausePoints).toEqual([expect.objectContaining({ display: null, inputFields: null })])
  })

  it('lists the paused parent run points when read by a settled resume attempt id', async () => {
    const runId = await pausedRun()
    const attempt = await PauseResumeManager.enqueueOrStartResume({
      executionId: runId,
      workflowId,
      contextId: 'approval',
      resumeInput: {},
      userId: ownerId,
    })
    /** The attempt settled without finishing the run, which still waits at its pause. */
    await db
      .update(resumeQueue)
      .set({ status: 'completed', completedAt: new Date() })
      .where(eq(resumeQueue.newExecutionId, attempt.resumeExecutionId))

    const run = await readRun(owner, attempt.resumeExecutionId, { includeOutput: true })
    expect(run).toMatchObject({ status: 'paused' })
    expect(run.pausePoints).toEqual([
      expect.objectContaining({
        contextId: 'approval',
        display: REDACTED_DISPLAY,
        inputFields: INPUT_FIELDS,
      }),
    ])
  })
})

describe("the workspace's paused-run list", () => {
  function listRuns(
    principal: typeof owner,
    options: { includeOutput: boolean; limit?: number; cursorKeys?: (string | number)[] }
  ) {
    return listPausedRuns.execute({
      principal,
      input: {
        workspaceId,
        includeOutput: options.includeOutput,
        sortOrder: 'desc',
        limit: options.limit ?? 25,
        cursorKeys: options.cursorKeys,
      },
    })
  }

  it('lists a run waiting on a human with the points its run detail shows', async () => {
    const runId = await pausedRun()

    const [page, run] = await Promise.all([
      listRuns(owner, { includeOutput: true }),
      readRun(owner, runId, { includeOutput: true }),
    ])
    const listed = page.runs.find((entry) => entry.runId === runId)
    expect(listed).toMatchObject({ workflowId, workflowName: 'Paused run fixture' })
    expect(listed?.points).toEqual(run.pausePoints)
    expect(JSON.stringify(page)).not.toContain(SECRET)
  })

  it('withholds reviewer content and resolved input fields from a viewer whose group hides execution data', async () => {
    const runId = await pausedRun()

    const page = await listRuns(restricted, { includeOutput: true })
    const listed = page.runs.find((entry) => entry.runId === runId)
    expect(listed?.points).toEqual([
      expect.objectContaining({ contextId: 'approval', display: null, inputFields: null }),
    ])
  })

  it('lists a legacy run whose pause points are stored as an array', async () => {
    const runId = generateId()
    await db.insert(pausedExecutions).values({
      id: generateId(),
      workflowId,
      executionId: runId,
      executionSnapshot: {},
      pausePoints: [
        {
          contextId: 'legacy-approval',
          blockId: 'approval',
          registeredAt: new Date().toISOString(),
          resumeStatus: 'paused',
          snapshotReady: true,
          response: {},
        },
      ],
      totalPauseCount: 1,
      status: 'paused',
    })

    const page = await listRuns(owner, { includeOutput: false })
    const listed = page.runs.find((entry) => entry.runId === runId)
    expect(listed?.points).toEqual([
      expect.objectContaining({ contextId: 'legacy-approval', kind: 'human', status: 'paused' }),
    ])
  })

  it('leaves out time-only pauses, archived workflows, and other workspaces', async () => {
    const humanPoint = {
      contextId: 'approval',
      blockId: 'approval',
      registeredAt: new Date().toISOString(),
      resumeStatus: 'paused',
      snapshotReady: true,
      response: {},
    }
    const pausedRow = (rowWorkflowId: string, pausePoints: unknown) => ({
      id: generateId(),
      workflowId: rowWorkflowId,
      executionId: generateId(),
      executionSnapshot: {},
      pausePoints,
      totalPauseCount: 1,
      status: 'paused',
    })
    const now = new Date()
    const archivedWorkflowId = generateId()
    const otherWorkspaceId = generateId()
    const otherWorkflowId = generateId()
    await insertWorkspaceFixture(db, {
      id: otherWorkspaceId,
      name: 'Other paused run fixture',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization',
    })
    await db.insert(workflow).values([
      {
        id: archivedWorkflowId,
        userId: ownerId,
        workspaceId,
        name: 'Archived paused run fixture',
        archivedAt: now,
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: otherWorkflowId,
        userId: ownerId,
        workspaceId: otherWorkspaceId,
        name: 'Other workspace paused run fixture',
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      },
    ])
    const timeOnly = pausedRow(workflowId, {
      wait: { ...humanPoint, contextId: 'wait', pauseKind: 'time', resumeAt: now.toISOString() },
    })
    const archived = pausedRow(archivedWorkflowId, { approval: humanPoint })
    const otherWorkspace = pausedRow(otherWorkflowId, { approval: humanPoint })
    try {
      await db.insert(pausedExecutions).values([timeOnly, archived, otherWorkspace])

      const page = await listRuns(owner, { includeOutput: false })
      const listedIds = page.runs.map((entry) => entry.runId)
      expect(listedIds).not.toContain(timeOnly.executionId)
      expect(listedIds).not.toContain(archived.executionId)
      expect(listedIds).not.toContain(otherWorkspace.executionId)
    } finally {
      await db
        .delete(pausedExecutions)
        .where(inArray(pausedExecutions.workflowId, [archivedWorkflowId, otherWorkflowId]))
      await db.delete(workflow).where(inArray(workflow.id, [archivedWorkflowId, otherWorkflowId]))
      await deleteWorkspaceFixture(db, eq(workspace.id, otherWorkspaceId))
    }
  })

  it('pages through the waiting runs without repeating one', async () => {
    await pausedRun()
    await pausedRun()

    const first = await listRuns(owner, { includeOutput: false, limit: 1 })
    expect(first.runs).toHaveLength(1)
    expect(first.nextCursorKeys).not.toBeNull()
    const second = await listRuns(owner, {
      includeOutput: false,
      limit: 1,
      cursorKeys: first.nextCursorKeys ?? undefined,
    })
    expect(second.runs).toHaveLength(1)
    expect(second.runs[0].runId).not.toBe(first.runs[0].runId)
    expect(second.runs[0].pausedAt.getTime()).toBeLessThanOrEqual(first.runs[0].pausedAt.getTime())
  })
})

describe('a run whose resumed execution failed', () => {
  /** What a failed resume leaves behind: the log failed, its point failed, the record still open. */
  async function settleAsFailed(runId: string) {
    const [row] = await db
      .select({ id: pausedExecutions.id, pausePoints: pausedExecutions.pausePoints })
      .from(pausedExecutions)
      .where(eq(pausedExecutions.executionId, runId))
    const points = row.pausePoints as Record<string, PausePoint>
    await db
      .update(pausedExecutions)
      .set({
        pausePoints: Object.fromEntries(
          Object.entries(points).map(([id, point]) => [id, { ...point, resumeStatus: 'failed' }])
        ),
      })
      .where(eq(pausedExecutions.id, row.id))
    await db
      .update(workflowExecutionLogs)
      .set({ status: 'failed', level: 'error', endedAt: new Date() })
      .where(eq(workflowExecutionLogs.executionId, runId))
  }

  async function listedStatus(runId: string) {
    const rows = await listWorkflowExecutions({ workflowId, limit: 100, order: 'desc' })
    return rows.data.find((row) => row.executionId === runId)?.status
  }

  it('reads failed in the run detail and the run list once no point can be resumed', async () => {
    const runId = await pausedRun()
    await settleAsFailed(runId)

    const run = await readRun(owner, runId, { includeOutput: false })
    expect(run).toMatchObject({ status: 'failed', paused: null, pausePoints: null })
    expect(await listedStatus(runId)).toBe('failed')
  })

  it('still reads paused while a point is waiting, even though the log has finished', async () => {
    const runId = await pausedRun()
    await db
      .update(workflowExecutionLogs)
      .set({ status: 'failed', level: 'error', endedAt: new Date() })
      .where(eq(workflowExecutionLogs.executionId, runId))

    const run = await readRun(owner, runId, { includeOutput: false })
    expect(run.status).toBe('paused')
    expect(run.pausePoints).toEqual([
      expect.objectContaining({ contextId: 'approval', status: 'paused' }),
    ])
    expect(await listedStatus(runId)).toBe('paused')
  })
})
