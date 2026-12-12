/**
 * Retrying failed runs from Logs, against real PostgreSQL. A deployed run that failed in a
 * block restarts from that block on the live deployment, without running the blocks before
 * it again; a run whose failed block is gone from the live deployment can only start over;
 * a run whose saved input the log cut down is never sent again; and a run in another
 * workspace cannot be reached by naming it.
 */
import { db } from '@sim/db'
import {
  permissions,
  user,
  userStats,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import type { BlockState, WorkflowState } from '@sim/workflow-types/workflow'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { retryWorkflowRuns } from '@/lib/workflows/application/retry-workflow-runs'
import { executeWorkflowService } from '@/lib/workflows/executor/execute-service'
import {
  getExecutionStateForWorkflow,
  getWorkflowExecutionLogStatus,
} from '@/lib/workflows/executor/execution-state'
import { invalidateDeployedStateCache } from '@/lib/workflows/persistence/utils'

const ownerId = generateId()
const workspaceId = generateId()
const otherWorkspaceId = generateId()
const workflowId = generateId()
const principal = createSessionPrincipal({ userId: ownerId })

function block(id: string, type: string, extra: Partial<BlockState> = {}): BlockState {
  return {
    id,
    type,
    name: id,
    position: { x: 0, y: 0 },
    enabled: true,
    outputs: {},
    subBlocks: {},
    ...extra,
  }
}

/** A start block, then one request to a host that never resolves, so the run fails in `failingId`. */
function deployedState(
  failingId: string,
  startId = 'start'
): WorkflowState & { variables: Record<string, never> } {
  return {
    blocks: {
      [startId]: block(startId, 'start_trigger'),
      [failingId]: block(failingId, 'api', {
        subBlocks: {
          url: { id: 'url', type: 'short-input', value: 'http://retry-runs.invalid/' },
          method: { id: 'method', type: 'dropdown', value: 'GET' },
        },
      }),
    },
    edges: [{ id: `${startId}-${failingId}`, source: startId, target: failingId }],
    loops: {},
    parallels: {},
    variables: {},
  }
}

/** Makes this state the live deployment, retiring the one before it. */
async function deploy(state: ReturnType<typeof deployedState>): Promise<string> {
  const id = generateId()
  const [{ next }] = await db
    .select({ next: sql<number>`coalesce(max(${workflowDeploymentVersion.version}), 0) + 1` })
    .from(workflowDeploymentVersion)
    .where(eq(workflowDeploymentVersion.workflowId, workflowId))
  await db
    .update(workflowDeploymentVersion)
    .set({ isActive: false })
    .where(eq(workflowDeploymentVersion.workflowId, workflowId))
  await db.insert(workflowDeploymentVersion).values({
    id,
    workflowId,
    version: Number(next),
    state,
    isActive: true,
  })
  invalidateDeployedStateCache()
  return id
}

async function settledStatus(executionId: string): Promise<string | undefined> {
  const deadline = Date.now() + 15_000
  for (;;) {
    const status = await getWorkflowExecutionLogStatus(executionId, workflowId)
    if (status === 'failed' || status === 'completed') return status
    if (Date.now() >= deadline) throw new Error(`Run ${executionId} did not settle`)
    await sleep(50)
  }
}

/** A failed run of the live deployment, as an API call would start it. */
async function failedDeployedRun(deploymentVersionId: string, input: unknown = {}) {
  const result = await executeWorkflowService({
    workflowId,
    principal,
    userId: ownerId,
    input,
    triggerType: 'api',
    requestId: generateId(),
    deploymentVersionId,
    useAuthenticatedUserAsActor: true,
    mode: 'sync',
  })
  if (!result.ok || !('status' in result)) throw new Error('The source run did not run')
  expect(await settledStatus(result.executionId)).toBe('failed')
  return result.executionId
}

async function retry(runIds: string[], from: 'failed_step' | 'start', asserted = workspaceId) {
  const { runs } = await retryWorkflowRuns.execute({
    principal,
    input: { assertedWorkspaceId: asserted, runIds, from },
  })
  return runs
}

async function ranBlocks(executionId: string): Promise<string[]> {
  const state = await getExecutionStateForWorkflow(executionId, workflowId)
  return (state?.blockLogs ?? []).map((log) => log.blockId)
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Retry runs fixture',
    email: `${ownerId}@retry-runs.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId: ownerId })
  for (const id of [workspaceId, otherWorkspaceId]) {
    await insertWorkspaceFixture(db, {
      id,
      name: 'Retry runs fixture',
      ownerId,
      billedAccountUserId: ownerId,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId: ownerId,
      entityType: 'workspace',
      entityId: id,
      permissionType: 'admin',
    })
  }
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Retry runs fixture',
    isDeployed: true,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
})

afterAll(async () => {
  await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.workflowId, workflowId))
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, otherWorkspaceId]))
  await db.delete(user).where(eq(user.id, ownerId))
  await closeRedisConnection()
  await db.$client.end()
})

describe('retrying a failed deployed run', () => {
  it('restarts from the failed block on the live deployment without running earlier blocks', async () => {
    const original = await deploy(deployedState('fetch'))
    const runId = await failedDeployedRun(original)
    expect(await ranBlocks(runId)).toEqual(['start', 'fetch'])

    const live = await deploy(deployedState('fetch'))
    const [outcome] = await retry([runId], 'failed_step')
    expect(outcome).toMatchObject({
      runId,
      status: 'started',
      from: { kind: 'failed_step', blockId: 'fetch', container: null },
    })
    if (outcome.status !== 'started') return

    expect(await settledStatus(outcome.newRunId)).toBe('failed')
    expect(await ranBlocks(outcome.newRunId)).toEqual(['fetch'])
    const [retried] = await db
      .select({
        deploymentVersionId: workflowExecutionLogs.deploymentVersionId,
        triggerBlockId: sql<
          string | null
        >`${workflowExecutionLogs.executionData}->'correlation'->>'triggerBlockId'`,
      })
      .from(workflowExecutionLogs)
      .where(eq(workflowExecutionLogs.executionId, outcome.newRunId))
    expect(retried).toEqual({ deploymentVersionId: live, triggerBlockId: 'start' })

    const [again] = await retry([outcome.newRunId], 'failed_step')
    expect(again).toMatchObject({
      status: 'started',
      from: { kind: 'failed_step', blockId: 'fetch' },
    })
    if (again.status === 'started') await settledStatus(again.newRunId)
  })

  it('offers only a start-over when the live deployment starts the failed block from a trigger the run did not use', async () => {
    const runId = await failedDeployedRun(await deploy(deployedState('fetch')))
    await deploy(deployedState('fetch', 'new-start'))

    const [outcome] = await retry([runId], 'failed_step')
    expect(outcome).toMatchObject({
      runId,
      status: 'needs_start',
      reason: 'earlier_step_not_saved',
    })
  })

  it('offers only a start-over when the failed block is gone from the live deployment', async () => {
    const runId = await failedDeployedRun(await deploy(deployedState('fetch')))
    await deploy(deployedState('renamed'))

    const [fromStep] = await retry([runId], 'failed_step')
    expect(fromStep).toMatchObject({ runId, status: 'needs_start', reason: 'step_not_deployed' })

    const [fromStart] = await retry([runId], 'start')
    expect(fromStart).toMatchObject({ runId, status: 'started', from: { kind: 'start' } })
    if (fromStart.status !== 'started') return
    expect(await settledStatus(fromStart.newRunId)).toBe('failed')
    expect(await ranBlocks(fromStart.newRunId)).toEqual(['start', 'renamed'])
  })

  it('never sends again an input the log saved cut down', async () => {
    const live = await deploy(deployedState('fetch'))
    const runId = await failedDeployedRun(live, { note: 'x'.repeat(20_000) })

    const [fromStart] = await retry([runId], 'start')
    expect(fromStart).toMatchObject({ runId, status: 'not_retried', reason: 'input_changed' })

    const [fromStep] = await retry([runId], 'failed_step')
    expect(fromStep).toMatchObject({ runId, status: 'started' })
    if (fromStep.status !== 'started') return
    expect(await settledStatus(fromStep.newRunId)).toBe('failed')

    const [retryFromStart] = await retry([fromStep.newRunId], 'start')
    expect(retryFromStart).toMatchObject({ status: 'not_retried', reason: 'input_changed' })
  })

  it('does not reach a run through a workspace it does not belong to', async () => {
    const runId = await failedDeployedRun(await deploy(deployedState('fetch')))
    const [outcome] = await retry([runId], 'failed_step', otherWorkspaceId)
    expect(outcome).toMatchObject({ runId, status: 'not_retried', reason: 'not_found' })
  })
})
