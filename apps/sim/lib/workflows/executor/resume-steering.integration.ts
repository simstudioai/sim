/**
 * Resume steering end to end, against real PostgreSQL and the real executor: a deployed run that
 * pauses for approval, is resumed by someone, and then reaches an Organization Search block, which
 * acts as the person who started the run. A run another member resumed must refuse there, and keep
 * refusing after a later timer resume, which records no resumer of its own.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  pausedExecutions,
  permissions,
  resumeQueue,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createBlock } from '@sim/testing/factories/block.factory'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { knowledgeAvailabilityMock } from '@sim/testing/mocks/knowledge-availability.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { executeWorkflowOperation } from '@/lib/workflows/application/execute-workflow'
import { resumeWorkflowRun } from '@/lib/workflows/application/resume-run'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import { loadWorkflowDeploymentSnapshot } from '@/lib/workflows/persistence/utils'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/knowledge/access/availability', () => knowledgeAvailabilityMock)

const organizationId = generateId()
const starterId = generateId()
const colleagueId = generateId()
const workspaceId = generateId()
const REFUSAL = 'this run was resumed by someone else'

const approval = (id: string) =>
  createBlock({
    id,
    type: 'human_in_the_loop',
    name: 'Approval',
    position: { x: 300, y: 0 },
    subBlocks: {
      inputFormat: {
        id: 'inputFormat',
        type: 'input-format',
        value: [{ id: 'approved', name: 'approved', type: 'boolean', required: true }],
      },
    },
  })

const chatHistory = (id: string) =>
  createBlock({
    id,
    type: 'organization',
    name: 'History',
    position: { x: 900, y: 0 },
    subBlocks: {
      operation: { id: 'operation', type: 'dropdown', value: 'list_my_chat_history' },
    },
  })

/** Deploys a chain of blocks, each running after the one before. */
async function deployChain(blocks: ReturnType<typeof createBlock>[]): Promise<string> {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: starterId,
    workspaceId,
    name: `Resume steering ${workflowId}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const saved = await saveWorkflowToNormalizedTables(workflowId, {
    blocks: Object.fromEntries(blocks.map((block) => [block.id, block])),
    edges: blocks.slice(1).map((block, index) => ({
      id: generateId(),
      source: blocks[index].id,
      target: block.id,
    })),
    loops: {},
    parallels: {},
  })
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
  const deployed = await loadWorkflowDeploymentSnapshot(workflowId)
  if (!deployed) throw new Error('The seeded draft has no deployment snapshot')
  await db
    .insert(workflowDeploymentVersion)
    .values({ id: generateId(), workflowId, version: 1, state: deployed, isActive: true })
  await db
    .update(workflow)
    .set({ isDeployed: true, deployedAt: now })
    .where(eq(workflow.id, workflowId))
  return workflowId
}

/** Starts the deployed workflow as its starter and waits for its pause to be published. */
async function pausedRun(workflowId: string) {
  const result = await executeWorkflowOperation.execute({
    principal: createSessionPrincipal({ userId: starterId, sessionId: generateId() }),
    input: {
      workflowId,
      requestId: generateId(),
      input: {},
      mode: 'sync',
      requestHeaders: new Headers(),
    },
  })
  if (!result.ok || !('status' in result) || result.status !== 'paused')
    throw new Error('Expected the run to pause')
  return pausedPoint(result.executionId)
}

async function pausedPoint(executionId: string, kind?: 'time') {
  return vi.waitFor(
    async () => {
      const [row] = await db
        .select()
        .from(pausedExecutions)
        .where(eq(pausedExecutions.executionId, executionId))
      const point = Object.values(
        (row?.pausePoints ?? {}) as Record<string, Record<string, unknown>>
      ).find(
        (candidate) =>
          candidate.resumeStatus === 'paused' && (!kind || candidate.pauseKind === kind)
      )
      if (!row || !point) throw new Error('Pause not yet published')
      return { row, executionId, contextId: String(point.contextId) }
    },
    { timeout: 20_000, interval: 250 }
  )
}

/** Approves the run as `userId`, through the same resume use case the API serves. */
function approveAs(userId: string, workflowId: string, runId: string, contextId: string) {
  return resumeWorkflowRun.execute({
    principal: createPersonalApiKeyPrincipal({ userId, keyId: generateId() }),
    input: { workflowId, runId, contextId, resumeInput: { approved: true }, surface: 'v2' },
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [starterId, colleagueId].map((id) => ({
      id,
      name: 'Resume steering fixture',
      email: `${id}@resume-steering.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Resume steering', createdAt: now })
  await db.insert(member).values(
    [starterId, colleagueId].map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      role: 'member',
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Resume steering fixture',
    ownerId: starterId,
    billedAccountUserId: starterId,
    organizationId,
  })
  await db.insert(permissions).values(
    [starterId, colleagueId].map((userId) => ({
      id: generateId(),
      userId,
      entityType: 'workspace' as const,
      entityId: workspaceId,
      permissionType: 'admin' as const,
    }))
  )
})

afterAll(async () => {
  const workflows = await db
    .select({ id: workflow.id })
    .from(workflow)
    .where(eq(workflow.workspaceId, workspaceId))
  const ids = workflows.map(({ id }) => id)
  if (ids.length) {
    const paused = await db
      .select({ executionId: pausedExecutions.executionId })
      .from(pausedExecutions)
      .where(inArray(pausedExecutions.workflowId, ids))
    for (const { executionId } of paused)
      await db.delete(resumeQueue).where(eq(resumeQueue.parentExecutionId, executionId))
    await db.delete(pausedExecutions).where(inArray(pausedExecutions.workflowId, ids))
    await db.delete(workflowExecutionLogs).where(inArray(workflowExecutionLogs.workflowId, ids))
    await db
      .delete(workflowExecutionSnapshots)
      .where(inArray(workflowExecutionSnapshots.workflowId, ids))
  }
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [starterId, colleagueId]))
  await db.$client.end()
})

it('lets the organization block act as the starter when the starter resumes the run', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId, contextId } = await pausedRun(workflowId)
  const resumed = await approveAs(starterId, workflowId, executionId, contextId)
  expect(resumed).toMatchObject({ kind: 'sync', success: true })
})

it('refuses the organization block in a run another member resumed', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId, contextId } = await pausedRun(workflowId)
  const resumed = await approveAs(colleagueId, workflowId, executionId, contextId)
  expect(resumed).toMatchObject({ kind: 'sync', success: false })
  expect(JSON.stringify(resumed)).toContain(REFUSAL)
})

it('keeps refusing after a later timer resume, which records no resumer of its own', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
    createBlock({
      id: generateId(),
      type: 'wait',
      name: 'Wait',
      position: { x: 600, y: 0 },
      subBlocks: {
        async: { id: 'async', type: 'switch', value: true },
        timeValue: { id: 'timeValue', type: 'short-input', value: '1' },
        timeUnitLong: { id: 'timeUnitLong', type: 'dropdown', value: 'minutes' },
      },
    }),
    chatHistory(generateId()),
  ])
  const { executionId, contextId } = await pausedRun(workflowId)
  const approved = await approveAs(colleagueId, workflowId, executionId, contextId)
  expect(approved).toMatchObject({ kind: 'sync', success: true, status: 'paused' })

  // The timer fires as the resume poller fires it: no caller, so no resumer recorded.
  const timer = await pausedPoint(executionId, 'time')
  const started = await PauseResumeManager.enqueueOrStartResume({
    executionId,
    workflowId,
    contextId: timer.contextId,
    resumeInput: {},
    userId: starterId,
    allowedPauseKinds: ['time'],
  })
  if (started.status !== 'starting') throw new Error('Expected the timer resume to start')
  const result = await PauseResumeManager.startResumeExecution({
    resumeEntryId: started.resumeEntryId,
    resumeExecutionId: started.resumeExecutionId,
    pausedExecution: started.pausedExecution,
    contextId: started.contextId,
    resumeInput: started.resumeInput,
    userId: started.userId,
  }).catch((error: { executionResult?: unknown }) => error.executionResult ?? error)
  expect(JSON.stringify(result)).toContain(REFUSAL)
})
