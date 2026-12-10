/**
 * Cancelling workflow-group runs on selected rows against real PostgreSQL: the row set is
 * cancelled the way one row is (other rows and the table's dispatches keep running), with one
 * dispatch read, in-flight scan and tombstone write however many rows are selected.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/async-jobs/config', () => ({
  getJobQueue: async () => ({ cancelByKey: () => {}, cancelJob: async () => {} }),
}))

import { db } from '@sim/db'
import {
  tableRowExecutions,
  tableRunDispatches,
  user,
  userTableDefinitions,
  userTableRows,
  workspace,
} from '@sim/db/schema'
import { captureStatements } from '@sim/db/testing/statements'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import type { TableSchema } from '@/lib/table/types'
import { cancelWorkflowGroupRuns } from '@/lib/table/workflow-columns'

const userId = generateId()
const workspaceId = generateId()
const GROUP_ID = 'group-1'

async function seedTable(rowCount: number) {
  const tableId = generateId()
  const schema: TableSchema = {
    columns: [
      { id: 'input', name: 'input', type: 'string' },
      { id: 'output', name: 'output', type: 'string', workflowGroupId: GROUP_ID },
    ],
    workflowGroups: [
      {
        id: GROUP_ID,
        workflowId: 'workflow-1',
        name: 'Workflow',
        dependencies: { columns: ['input'] },
        outputs: [{ blockId: 'block-1', path: 'result', columnName: 'output' }],
      },
    ],
  }
  await db
    .insert(userTableDefinitions)
    .values({ id: tableId, workspaceId, name: tableId, schema, createdBy: userId })
  const rowIds = Array.from({ length: rowCount }, (_, index) => `${tableId}-${index}`)
  await db.insert(userTableRows).values(
    rowIds.map((id, index) => ({
      id,
      tableId,
      workspaceId,
      data: { input: `value ${index}` },
      orderKey: `a${index}`,
      position: index,
    }))
  )
  return { tableId, rowIds }
}

async function seedActiveDispatch(tableId: string) {
  const id = generateId()
  await db.insert(tableRunDispatches).values({
    id,
    tableId,
    workspaceId,
    requestId: generateId(),
    mode: 'incomplete',
    scope: { groupIds: [GROUP_ID] },
    status: 'dispatching',
  })
  return id
}

async function dispatchStatus(id: string) {
  const [row] = await db
    .select({ status: tableRunDispatches.status })
    .from(tableRunDispatches)
    .where(eq(tableRunDispatches.id, id))
  return row?.status
}

describe('cancelling workflow-group runs on selected rows in PostgreSQL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Row cancel fixture',
      email: `${userId}@row-cancel.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Row cancel fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('tombstones 20 rows ahead of a running dispatch with the same statements as 2', async () => {
    async function cancelStatementCount(count: number) {
      const { tableId, rowIds } = await seedTable(count)
      const dispatchId = await seedActiveDispatch(tableId)
      const statements = await captureStatements(db, () =>
        cancelWorkflowGroupRuns(tableId, undefined, { groupIds: [GROUP_ID], rowIds })
      )
      const tombstones = await db
        .select({ rowId: tableRowExecutions.rowId })
        .from(tableRowExecutions)
        .where(
          and(eq(tableRowExecutions.tableId, tableId), eq(tableRowExecutions.status, 'cancelled'))
        )
      expect(tombstones.map((row) => row.rowId).sort()).toEqual([...rowIds].sort())
      expect(await dispatchStatus(dispatchId)).toBe('dispatching')
      return statements.length
    }

    expect(await cancelStatementCount(20)).toBe(await cancelStatementCount(2))
  })

  it('cancels only the selected rows and leaves the table dispatch running', async () => {
    const { tableId, rowIds } = await seedTable(2)
    const [selected, unselected] = rowIds
    const dispatchId = await seedActiveDispatch(tableId)
    await db.insert(tableRowExecutions).values(
      rowIds.map((rowId) => ({
        tableId,
        rowId,
        groupId: GROUP_ID,
        status: 'running',
        workflowId: 'workflow-1',
      }))
    )

    expect(
      await cancelWorkflowGroupRuns(tableId, undefined, {
        groupIds: [GROUP_ID],
        rowIds: [selected],
      })
    ).toBe(1)

    const states = await db
      .select({ rowId: tableRowExecutions.rowId, status: tableRowExecutions.status })
      .from(tableRowExecutions)
      .where(inArray(tableRowExecutions.rowId, rowIds))
    expect(new Map(states.map((row) => [row.rowId, row.status]))).toEqual(
      new Map([
        [selected, 'cancelled'],
        [unselected, 'running'],
      ])
    )
    expect(await dispatchStatus(dispatchId)).toBe('dispatching')
  })
})
