/**
 * The run status poll, the paused-execution list, the execution snapshot view,
 * and the run log detail against real PostgreSQL, recording every value the client receives over
 * the wire: a poll fetches a run's execution data only when it reads it, the
 * paused list never fetches the serialized execution snapshot it does not
 * return, and the snapshot view fetches no execution data for a refused caller
 * and no workflow of another workspace. The log detail joins only the custom
 * block runs that the run being read invoked.
 */
import {
  customBlock,
  organization,
  pausedExecutions,
  permissions,
  user,
  workflow,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createExecutorPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  received: [] as unknown[],
  closeClients: [] as Array<() => Promise<void>>,
}))

vi.mock('@sim/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sim/db')>()
  const { default: postgres } = await import('postgres')
  const { drizzle } = await import('drizzle-orm/postgres-js')
  const schema = await import('@sim/db/schema')
  const { withUtcTimestamps } = await import('@sim/db/timestamps')
  const { readTestDatabaseUrl } = await import('@sim/db/testing/test-infrastructure')
  const client = postgres(
    readTestDatabaseUrl(),
    withUtcTimestamps({
      max: 4,
      prepare: false,
      fetch_types: false,
      connection: {},
      onnotice: () => {},
      transform: {
        value: {
          from: (value: unknown) => {
            harness.received.push(value)
            return value
          },
        },
      },
    })
  )
  harness.closeClients.push(() => client.end())
  const recorded = drizzle(client, { schema })
  return { ...actual, db: recorded, dbReplica: recorded, dbFor: () => recorded }
})

import { db } from '@sim/db'
import { LOGS_DELEGATION_AUDIENCE } from '@/lib/logs/application/authorization'
import { readExecutionSnapshotUseCase } from '@/lib/logs/application/read-execution-snapshot'
import { readLogDetail } from '@/lib/logs/fetch-log-detail'
import { buildCustomBlockCorrelation } from '@/lib/workflows/custom-blocks/child-execution'
import { getWorkflowExecutionStatus } from '@/lib/workflows/executor/execution-status'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'

const ids = {
  owner: `execution-read-payloads-${generateId()}`,
  workspace: generateId(),
  workflow: generateId(),
  snapshot: generateId(),
}

/** Whether `marker` reached the client in any value since the last reset. */
function fetched(marker: string): boolean {
  return JSON.stringify(harness.received).includes(marker)
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ids.owner,
    name: 'Execution Read Payloads',
    email: `${ids.owner}@execution-read-payloads.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: ids.workspace,
    name: 'Execution Read Payloads',
    ownerId: ids.owner,
    billedAccountUserId: ids.owner,
  })
  await db.insert(workflow).values({
    id: ids.workflow,
    userId: ids.owner,
    workspaceId: ids.workspace,
    name: 'Execution Read Payloads',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(workflowExecutionSnapshots).values({
    id: ids.snapshot,
    workflowId: ids.workflow,
    stateHash: ids.snapshot,
    stateData: {},
  })
}, 30_000)

afterAll(async () => {
  await db.delete(pausedExecutions).where(eq(pausedExecutions.workflowId, ids.workflow))
  await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.workflowId, ids.workflow))
  await db.delete(workflowExecutionSnapshots).where(eq(workflowExecutionSnapshots.id, ids.snapshot))
  await db.delete(workflow).where(eq(workflow.id, ids.workflow))
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspace))
  await db.delete(user).where(eq(user.id, ids.owner))
  await Promise.all(harness.closeClients.map((close) => close()))
})

describe('run status poll', () => {
  it.each([
    { status: 'running', includeOutput: true, readsExecutionData: false },
    { status: 'completed', includeOutput: false, readsExecutionData: false },
    { status: 'completed', includeOutput: true, readsExecutionData: true },
    { status: 'failed', includeOutput: false, readsExecutionData: true },
  ])(
    'fetches execution data for a $status run polled with includeOutput=$includeOutput only when it reads it',
    async ({ status, includeOutput, readsExecutionData }) => {
      const executionId = generateId()
      const marker = `execution-data-${executionId}`
      await db.insert(workflowExecutionLogs).values({
        id: generateId(),
        workflowId: ids.workflow,
        workspaceId: ids.workspace,
        executionId,
        stateSnapshotId: ids.snapshot,
        level: status === 'failed' ? 'error' : 'info',
        status,
        trigger: 'api',
        startedAt: new Date(),
        executionData: { error: marker, finalOutput: { marker } },
      })
      harness.received.length = 0

      const result = await getWorkflowExecutionStatus({
        workflowId: ids.workflow,
        executionId,
        includeOutput,
        selectedOutputs: [],
        workspaceId: ids.workspace,
        viewer: null,
      })

      expect(result?.status).toBe(status)
      expect(fetched(marker)).toBe(readsExecutionData)
    }
  )
})

describe('paused execution list', () => {
  it('returns trigger ids without fetching the serialized execution snapshot', async () => {
    const executionId = generateId()
    const marker = `serialized-snapshot-${executionId}`
    await db.insert(pausedExecutions).values({
      id: generateId(),
      workflowId: ids.workflow,
      executionId,
      executionSnapshot: { snapshot: marker, triggerIds: ['trigger-1'] },
      pausePoints: {
        approval: {
          contextId: 'approval',
          pauseKind: 'human',
          resumeStatus: 'paused',
          response: {},
          registeredAt: new Date().toISOString(),
          snapshotReady: true,
        },
      },
      totalPauseCount: 1,
    })
    harness.received.length = 0

    const listed = await PauseResumeManager.listPausedExecutions({ workflowId: ids.workflow })

    expect(listed.map((paused) => [paused.executionId, paused.triggerIds])).toEqual([
      [executionId, ['trigger-1']],
    ])
    expect(fetched(marker)).toBe(false)
  })
})

describe('execution snapshot view', () => {
  it('fetches no execution data for a caller it then refuses', async () => {
    const executionId = generateId()
    const marker = `execution-data-${executionId}`
    await db.insert(workflowExecutionLogs).values({
      id: generateId(),
      workflowId: ids.workflow,
      workspaceId: ids.workspace,
      executionId,
      stateSnapshotId: ids.snapshot,
      level: 'info',
      status: 'completed',
      trigger: 'api',
      startedAt: new Date(),
      executionData: { finalOutput: { marker } },
    })
    harness.received.length = 0
    const otherWorkspaceExecutor = createExecutorPrincipal({
      subjectUserId: undefined,
      workspaceId: generateId(),
      audience: LOGS_DELEGATION_AUDIENCE,
      delegationContext: {
        kind: 'workflow_execution',
        workflowId: ids.workflow,
        currentWorkflow: {
          workflowId: ids.workflow,
          mode: 'deployment',
          deploymentVersionId: 'deployment-1',
        },
      },
    })

    await expect(
      readExecutionSnapshotUseCase.execute({
        principal: otherWorkspaceExecutor,
        input: { executionId },
      })
    ).rejects.toMatchObject({ code: 'not_found' })

    expect(fetched(marker)).toBe(false)
  })

  it('returns the child workflows of its own workspace and never fetches one from another', async () => {
    const otherWorkspace = generateId()
    const own = { workflow: generateId(), snapshot: generateId(), marker: generateId() }
    const foreign = { workflow: generateId(), snapshot: generateId(), marker: generateId() }
    const executionId = generateId()
    const now = new Date()

    await insertWorkspaceFixture(db, {
      id: otherWorkspace,
      name: 'Execution Read Payloads Other',
      ownerId: ids.owner,
      billedAccountUserId: ids.owner,
    })
    try {
      await db.insert(permissions).values({
        id: generateId(),
        userId: ids.owner,
        entityType: 'workspace',
        entityId: ids.workspace,
        permissionType: 'read',
      })
      await db.insert(workflow).values(
        [
          { id: own.workflow, workspaceId: ids.workspace },
          { id: foreign.workflow, workspaceId: otherWorkspace },
        ].map((row) => ({
          ...row,
          userId: ids.owner,
          name: row.id,
          lastSynced: now,
          createdAt: now,
          updatedAt: now,
        }))
      )
      await db.insert(workflowExecutionSnapshots).values(
        [own, foreign].map((child) => ({
          id: child.snapshot,
          workflowId: child.workflow,
          stateHash: child.snapshot,
          stateData: { marker: child.marker },
        }))
      )
      await db.insert(workflowExecutionLogs).values({
        id: generateId(),
        workflowId: ids.workflow,
        workspaceId: ids.workspace,
        executionId,
        stateSnapshotId: ids.snapshot,
        level: 'info',
        status: 'completed',
        trigger: 'api',
        startedAt: now,
        executionData: {
          traceSpans: [own, foreign].map((child) => ({
            id: child.workflow,
            name: 'Child',
            type: 'workflow',
            duration: 1,
            startTime: now.toISOString(),
            endTime: now.toISOString(),
            status: 'success',
            childWorkflowSnapshotId: child.snapshot,
          })),
        },
      })
      harness.received.length = 0

      const result = await readExecutionSnapshotUseCase.execute({
        principal: createSessionPrincipal({ userId: ids.owner }),
        input: { executionId },
      })

      expect(result.childWorkflowSnapshots).toEqual({ [own.snapshot]: { marker: own.marker } })
      expect(fetched(foreign.marker)).toBe(false)
    } finally {
      const workflows = [own.workflow, foreign.workflow]
      await db
        .delete(workflowExecutionSnapshots)
        .where(inArray(workflowExecutionSnapshots.workflowId, workflows))
      await db.delete(workflow).where(inArray(workflow.id, workflows))
      await db.delete(permissions).where(eq(permissions.entityId, ids.workspace))
      await deleteWorkspaceFixture(db, eq(workspace.id, otherWorkspace))
    }
  })
})

describe('run log detail', () => {
  it('joins the custom block runs it invoked and no run that another run invoked', async () => {
    const now = new Date()
    const executionId = generateId()
    const publisher = (invokedBy: string) => ({
      organization: generateId(),
      workspace: generateId(),
      workflow: generateId(),
      snapshot: generateId(),
      execution: generateId(),
      marker: `marker-${generateId()}`,
      invokedBy,
    })
    const own = publisher(executionId)
    const foreign = publisher(generateId())
    /** The same traced block as `own`, run by someone else in its organization. */
    const colleague = {
      ...own,
      execution: generateId(),
      marker: `marker-${generateId()}`,
      invokedBy: generateId(),
    }
    const publishers = [own, foreign]
    const span = (name: string, fields: Record<string, unknown>) => ({
      id: generateId(),
      name,
      type: 'custom_block',
      duration: 1,
      startTime: now.toISOString(),
      endTime: now.toISOString(),
      status: 'success',
      ...fields,
    })

    await db.insert(organization).values(
      publishers.map((row) => ({
        id: row.organization,
        name: 'Execution Read Payloads',
        slug: row.organization,
        createdAt: now,
        updatedAt: now,
      }))
    )
    try {
      await insertWorkspaceFixture(
        db,
        publishers.map((row) => ({
          id: row.workspace,
          name: 'Execution Read Payloads Publisher',
          ownerId: ids.owner,
          billedAccountUserId: ids.owner,
          organizationId: row.organization,
          workspaceMode: 'organization' as const,
        }))
      )
      await db.insert(workflow).values(
        publishers.map((row) => ({
          id: row.workflow,
          workspaceId: row.workspace,
          userId: ids.owner,
          name: row.workflow,
          lastSynced: now,
          createdAt: now,
          updatedAt: now,
        }))
      )
      await db.insert(customBlock).values(
        publishers.map((row) => ({
          id: generateId(),
          organizationId: row.organization,
          workflowId: row.workflow,
          type: `custom_block_${row.workflow}`,
          name: 'Traced block',
          traceChildRuns: true,
        }))
      )
      await db.insert(workflowExecutionSnapshots).values(
        publishers.map((row) => ({
          id: row.snapshot,
          workflowId: row.workflow,
          stateHash: row.snapshot,
          stateData: {},
        }))
      )
      const log = { level: 'info', status: 'completed', startedAt: now }
      await db.insert(workflowExecutionLogs).values([
        ...[own, foreign, colleague].map((row) => ({
          ...log,
          id: generateId(),
          workflowId: row.workflow,
          workspaceId: row.workspace,
          executionId: row.execution,
          stateSnapshotId: row.snapshot,
          trigger: 'custom_block',
          executionData: {
            correlation: buildCustomBlockCorrelation({
              invokerExecutionId: row.invokedBy,
              blockType: `custom_block_${row.workflow}`,
            }),
            traceSpans: [span(row.marker, {})],
          },
        })),
        {
          ...log,
          id: generateId(),
          workflowId: ids.workflow,
          workspaceId: ids.workspace,
          executionId,
          stateSnapshotId: ids.snapshot,
          trigger: 'api',
          executionData: {
            traceSpans: [own, foreign, colleague].map((row) =>
              span('Traced block', { childExecutionId: row.execution })
            ),
          },
        },
      ])

      const detail = await readLogDetail({
        viewerUserId: ids.owner,
        workspaceId: ids.workspace,
        lookupColumn: 'executionId',
        lookupValue: executionId,
        hideCostInfo: true,
      })

      const joined = JSON.stringify(detail)
      expect([own, foreign, colleague].map((row) => joined.includes(row.marker))).toEqual([
        true,
        false,
        false,
      ])
    } finally {
      const workflows = publishers.map((row) => row.workflow)
      await db
        .delete(workflowExecutionLogs)
        .where(inArray(workflowExecutionLogs.workflowId, workflows))
      await db
        .delete(workflowExecutionSnapshots)
        .where(inArray(workflowExecutionSnapshots.workflowId, workflows))
      await db.delete(workflow).where(inArray(workflow.id, workflows))
      await deleteWorkspaceFixture(
        db,
        inArray(
          workspace.id,
          publishers.map((row) => row.workspace)
        )
      )
      await db.delete(organization).where(
        inArray(
          organization.id,
          publishers.map((row) => row.organization)
        )
      )
    }
  })
})
