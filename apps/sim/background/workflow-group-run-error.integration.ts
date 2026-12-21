/**
 * What a table reader sees after a workflow cell run fails, against real PostgreSQL and the real
 * executor: the deployed workflow's request block fails with an error that repeats a value the run
 * resolved from a workspace secret. The cell keeps the error, with the secret named in place of its
 * value, and its execution id leads to the run's log.
 */
import { db } from '@sim/db'
import {
  permissions,
  tableRowExecutions,
  user,
  userTableDefinitions,
  userTableRows,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
  workspaceEnvironment,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const captured = vi.hoisted(() => ({
  runErrors: [] as unknown[],
  tableEvents: [] as unknown[],
}))

/** The run's own throw, recorded so the test can show the cell had a secret to hold back. */
vi.mock('@/lib/workflows/executor/execute-workflow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows/executor/execute-workflow')>()
  return {
    ...actual,
    executeWorkflow: (...args: Parameters<typeof actual.executeWorkflow>) =>
      actual.executeWorkflow(...args).catch((error: unknown) => {
        captured.runErrors.push(error)
        throw error
      }),
  }
})
/** The realtime cell updates table readers receive. */
vi.mock('@/lib/table/events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/table/events')>()),
  appendTableEvent: async (event: unknown) => {
    captured.tableEvents.push(event)
    return null
  },
}))

import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { encryptSecret } from '@/lib/core/security/encryption'
import type { TableSchema } from '@/lib/table/types'
import { runRowCascadeLoop } from '@/background/workflow-column-execution'

const ownerId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const tableId = generateId()
const rowId = generateId()
const executionId = generateId()
const GROUP_ID = 'group-1'
const SECRET = `resolved-secret-${generateId()}`

function block(id: string, type: string, subBlocks: Record<string, unknown>) {
  return {
    id,
    type,
    name: id,
    enabled: true,
    position: { x: 0, y: 0 },
    outputs: {},
    subBlocks: Object.fromEntries(
      Object.entries(subBlocks).map(([key, value]) => [
        key,
        { id: key, type: 'short-input', value },
      ])
    ),
  }
}

/** The request fails on its first try, and its error repeats the address it resolved. */
const deployedState = {
  blocks: {
    start: block('start', 'start_trigger', {}),
    request: block('request', 'api', { url: 'ftp://{{API_KEY}}', method: 'GET' }),
  },
  edges: [{ id: 'start-request', source: 'start', target: 'request' }],
  loops: {},
  parallels: {},
  variables: {},
}

const tableSchema: TableSchema = {
  columns: [{ id: 'response', name: 'response', type: 'string', workflowGroupId: GROUP_ID }],
  workflowGroups: [
    {
      id: GROUP_ID,
      workflowId,
      name: 'Request',
      outputs: [{ blockId: 'request', path: 'data', columnName: 'response' }],
    },
  ],
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Cell run error fixture',
    email: `${ownerId}@cell-run-error.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Cell run error fixture',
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
  await db.insert(workspaceEnvironment).values({
    id: generateId(),
    workspaceId,
    variables: { API_KEY: (await encryptSecret(SECRET)).encrypted },
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Cell run error fixture',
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
  await db
    .insert(userTableDefinitions)
    .values({ id: tableId, workspaceId, name: tableId, schema: tableSchema, createdBy: ownerId })
  await db
    .insert(userTableRows)
    .values({ id: rowId, tableId, workspaceId, data: {}, orderKey: 'a0', position: 0 })
})

afterAll(async () => {
  await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.workflowId, workflowId))
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
  await db.delete(permissions).where(eq(permissions.entityId, workspaceId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, ownerId))
})

describe('a workflow cell whose run fails with a resolved secret in its error', () => {
  it('stores and sends the error with the secret named, and points to the run log', async () => {
    await runRowCascadeLoop({
      tableId,
      tableName: tableId,
      rowId,
      groupId: GROUP_ID,
      workflowId,
      workspaceId,
      executionId,
      executionTimeoutMs: 60_000,
      triggeredByUserId: ownerId,
      capabilityGovernedUserId: null,
      capabilityGovernedHoldsGrants: false,
      billingAttribution: await resolveBillingAttribution({ actorUserId: ownerId, workspaceId }),
    })

    /** The run threw the value it resolved, so the cell had something to hold back. */
    expect(captured.runErrors).toHaveLength(1)
    expect((captured.runErrors[0] as Error).message).toContain(SECRET)

    const [cell] = await db
      .select()
      .from(tableRowExecutions)
      .where(and(eq(tableRowExecutions.rowId, rowId), eq(tableRowExecutions.groupId, GROUP_ID)))
    expect(cell).toMatchObject({ status: 'error', executionId })
    expect(JSON.stringify(cell)).not.toContain(SECRET)
    expect(cell?.error).toMatch(/^request: /)
    expect(cell?.error).toContain('{{API_KEY}}')
    expect(cell?.blockErrors).toEqual({ request: expect.stringContaining('{{API_KEY}}') })

    expect(captured.tableEvents.length).toBeGreaterThan(0)
    expect(JSON.stringify(captured.tableEvents)).not.toContain(SECRET)

    const [log] = await db
      .select({ status: workflowExecutionLogs.status })
      .from(workflowExecutionLogs)
      .where(eq(workflowExecutionLogs.executionId, executionId))
    expect(log?.status).toBe('failed')
  }, 60_000)
})
