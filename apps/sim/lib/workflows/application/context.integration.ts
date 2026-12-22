/**
 * Workflow application contexts against real PostgreSQL: one statement resolves a workflow with
 * its workspace, and one statement resolves a live execution by its own log or by the run it
 * resumes, while an absent, archived, or foreign workflow and an archived workspace stay not-found.
 */
import { db } from '@sim/db'
import {
  pausedExecutions,
  resumeQueue,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { captureStatements } from '@sim/db/testing/statements'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  resolveActiveWorkflowApplicationContext,
  resolveActiveWorkflowExecutionApplicationContext,
  resolveArchivedWorkflowApplicationContext,
} from '@/lib/workflows/application/context'

const ownerId = generateId()
const activeWorkspaceId = generateId()
const archivedWorkspaceId = generateId()
const activeWorkflowId = generateId()
const archivedWorkflowId = generateId()
const archivedWorkspaceWorkflowId = generateId()
const activeRunId = generateId()
const archivedWorkflowRunId = generateId()
const archivedWorkspaceRunId = generateId()
const snapshotId = generateId()
const deploymentVersionId = generateId()
const resumedRunId = generateId()
const conflictingRunId = generateId()
const finishedRunId = generateId()
const unclaimedResumeRunId = generateId()
const workspaceIds = [activeWorkspaceId, archivedWorkspaceId]
const workflowIds = [activeWorkflowId, archivedWorkflowId, archivedWorkspaceWorkflowId]

const notFound = (message: string) => ({ code: 'not_found', message })

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Workflow context fixture',
    email: `${ownerId}@workflow-context.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, [
    {
      id: activeWorkspaceId,
      name: 'Workflow context fixture',
      ownerId,
      billedAccountUserId: ownerId,
      allowPersonalApiKeys: false,
    },
    {
      id: archivedWorkspaceId,
      name: 'Archived workflow context fixture',
      ownerId,
      billedAccountUserId: ownerId,
      archivedAt: now,
    },
  ])
  await db.insert(workflow).values(
    [
      { id: activeWorkflowId, workspaceId: activeWorkspaceId, archivedAt: null },
      { id: archivedWorkflowId, workspaceId: activeWorkspaceId, archivedAt: now },
      { id: archivedWorkspaceWorkflowId, workspaceId: archivedWorkspaceId, archivedAt: null },
    ].map((row) => ({
      ...row,
      userId: ownerId,
      name: `Workflow context fixture ${row.id}`,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  // An inactive version: a live run keeps the version it started on after a newer deploy.
  await db.insert(workflowDeploymentVersion).values({
    id: deploymentVersionId,
    workflowId: activeWorkflowId,
    version: 1,
    state: { blocks: {}, edges: [], loops: {}, parallels: {} },
    isActive: false,
  })
  await db
    .insert(workflowExecutionSnapshots)
    .values({ id: snapshotId, workflowId: activeWorkflowId, stateHash: snapshotId, stateData: {} })
  await db.insert(workflowExecutionLogs).values(
    [
      {
        executionId: activeRunId,
        workflowId: activeWorkflowId,
        workspaceId: activeWorkspaceId,
        deploymentVersionId,
      },
      {
        executionId: archivedWorkflowRunId,
        workflowId: archivedWorkflowId,
        workspaceId: activeWorkspaceId,
      },
      {
        executionId: archivedWorkspaceRunId,
        workflowId: archivedWorkspaceWorkflowId,
        workspaceId: archivedWorkspaceId,
      },
      {
        executionId: conflictingRunId,
        workflowId: activeWorkflowId,
        workspaceId: activeWorkspaceId,
      },
      {
        executionId: finishedRunId,
        workflowId: activeWorkflowId,
        workspaceId: activeWorkspaceId,
        status: 'completed',
      },
    ].map((row) => ({
      id: generateId(),
      stateSnapshotId: snapshotId,
      level: 'info',
      status: 'running',
      ...row,
      trigger: 'api',
      startedAt: now,
    }))
  )
  // A claimed resume runs under its own id; `conflictingRunId` also has a log of its own, and a
  // pending resume has no authority yet.
  for (const [parentExecutionId, newExecutionId, workflowId, status] of [
    [activeRunId, resumedRunId, activeWorkflowId, 'claimed'],
    [archivedWorkflowRunId, conflictingRunId, archivedWorkflowId, 'claimed'],
    [conflictingRunId, unclaimedResumeRunId, activeWorkflowId, 'pending'],
  ]) {
    const pausedExecutionId = generateId()
    await db.insert(pausedExecutions).values({
      id: pausedExecutionId,
      workflowId,
      executionId: parentExecutionId,
      executionSnapshot: {},
      pausePoints: {},
      totalPauseCount: 1,
    })
    await db.insert(resumeQueue).values({
      id: generateId(),
      pausedExecutionId,
      parentExecutionId,
      newExecutionId,
      contextId: generateId(),
      status,
    })
  }
})

afterAll(async () => {
  await db
    .delete(workflowExecutionLogs)
    .where(inArray(workflowExecutionLogs.workspaceId, workspaceIds))
  await db.delete(workflowExecutionSnapshots).where(eq(workflowExecutionSnapshots.id, snapshotId))
  await db.delete(workflow).where(inArray(workflow.id, workflowIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db.delete(user).where(eq(user.id, ownerId))
})

describe('workflow application contexts in PostgreSQL', () => {
  it('resolves a workflow and its workspace policy in one statement', async () => {
    let context: Awaited<ReturnType<typeof resolveActiveWorkflowApplicationContext>> | undefined
    const statements = await captureStatements(db, async () => {
      context = await resolveActiveWorkflowApplicationContext({
        workflowId: activeWorkflowId,
        assertedWorkspaceId: activeWorkspaceId,
      })
    })
    expect(statements).toHaveLength(1)
    expect(context).toMatchObject({
      workflowId: activeWorkflowId,
      workspaceId: activeWorkspaceId,
      workspaceOrganizationId: null,
      allowPersonalApiKeys: false,
      billedAccountUserId: ownerId,
      workflow: { id: activeWorkflowId, workspaceId: activeWorkspaceId },
    })
  })

  it('reads an absent workflow, a foreign assertion, and an archived workspace as not found', async () => {
    for (const input of [
      { workflowId: generateId() },
      { workflowId: activeWorkflowId, assertedWorkspaceId: archivedWorkspaceId },
      { workflowId: archivedWorkspaceWorkflowId },
    ]) {
      await expect(resolveActiveWorkflowApplicationContext(input)).rejects.toMatchObject(
        notFound('Workflow not found')
      )
      await expect(resolveArchivedWorkflowApplicationContext(input)).rejects.toMatchObject(
        notFound('Workflow not found')
      )
    }
  })

  it('hides an archived workflow from the active context and reaches it from the archived one', async () => {
    await expect(
      resolveActiveWorkflowApplicationContext({ workflowId: archivedWorkflowId })
    ).rejects.toMatchObject(notFound('Workflow not found'))
    await expect(
      resolveArchivedWorkflowApplicationContext({ workflowId: archivedWorkflowId })
    ).resolves.toMatchObject({
      workflowId: archivedWorkflowId,
      workspaceId: activeWorkspaceId,
      workflow: { archivedAt: expect.any(Date) },
    })
  })

  it('resolves a live execution with its workflow and workspace in one statement', async () => {
    let context:
      Awaited<ReturnType<typeof resolveActiveWorkflowExecutionApplicationContext>> | undefined
    const statements = await captureStatements(db, async () => {
      context = await resolveActiveWorkflowExecutionApplicationContext({
        runId: activeRunId,
        assertedWorkflowId: activeWorkflowId,
      })
    })
    expect(statements).toHaveLength(1)
    expect(context).toMatchObject({
      runId: activeRunId,
      workflowId: activeWorkflowId,
      workspaceId: activeWorkspaceId,
      allowPersonalApiKeys: false,
      billedAccountUserId: ownerId,
      deploymentVersionId,
    })
  })

  it('resolves a claimed resume by the run it resumes, in one statement', async () => {
    let context:
      Awaited<ReturnType<typeof resolveActiveWorkflowExecutionApplicationContext>> | undefined
    const statements = await captureStatements(db, async () => {
      context = await resolveActiveWorkflowExecutionApplicationContext({ runId: resumedRunId })
    })
    expect(statements).toHaveLength(1)
    expect(context).toMatchObject({
      runId: resumedRunId,
      workflowId: activeWorkflowId,
      workspaceId: activeWorkspaceId,
      deploymentVersionId,
    })
  })

  it('refuses a run whose own log and resumed run name different workflows', async () => {
    await expect(
      resolveActiveWorkflowExecutionApplicationContext({ runId: conflictingRunId })
    ).rejects.toThrow('conflicting durable authority bindings')
  })

  it('reads an unknown, finished or unclaimed run, or a mismatched asserted workflow, as run not found', async () => {
    for (const runId of [generateId(), finishedRunId, unclaimedResumeRunId]) {
      await expect(
        resolveActiveWorkflowExecutionApplicationContext({ runId })
      ).rejects.toMatchObject(notFound('Run not found'))
    }
    await expect(
      resolveActiveWorkflowExecutionApplicationContext({
        runId: activeRunId,
        assertedWorkflowId: archivedWorkflowId,
      })
    ).rejects.toMatchObject(notFound('Run not found'))
  })

  it('reads a running log on an archived workflow or in an archived workspace as workflow not found', async () => {
    for (const runId of [archivedWorkflowRunId, archivedWorkspaceRunId]) {
      await expect(
        resolveActiveWorkflowExecutionApplicationContext({ runId })
      ).rejects.toMatchObject(notFound('Workflow not found'))
    }
  })
})
