/**
 * The total a page of rows is read with, against real PostgreSQL: always what counting the rows the
 * page is drawn from gives, whichever way they were written.
 */
import { db } from '@sim/db'
import {
  tableJobs,
  user,
  userTableDefinitions,
  userTableRowChanges,
  userTableRows,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { tableBillingMock, tableBillingMockFns } from '@sim/testing/mocks/table-billing.mock'
import { tableTriggerMock } from '@sim/testing/mocks/table-trigger.mock'
import { tableWorkflowColumnsMock } from '@sim/testing/mocks/table-workflow-columns.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/table/billing', () => tableBillingMock)
vi.mock('@/lib/table/trigger', () => tableTriggerMock)
vi.mock('@/lib/table/workflow-columns', () => tableWorkflowColumnsMock)

import { bulkInsertImportBatch, deleteAllTableRows } from '@/lib/table/import-data'
import { foldTableRowChanges } from '@/lib/table/row-changes'
import { batchInsertRows, deleteRowsByFilter, queryRows } from '@/lib/table/rows/service'
import { getTableById } from '@/lib/table/service'
import type { QueryOptions, TableDefinition, TableDeleteJobPayload } from '@/lib/table/types'

const workspaceId = generateId()
const userId = generateId()

async function createTable(): Promise<TableDefinition> {
  const id = generateId()
  await db.insert(userTableDefinitions).values({
    id,
    workspaceId,
    name: id,
    createdBy: userId,
    schema: { columns: [{ id: 'note', name: 'note', type: 'string' }] },
  })
  const table = await getTableById(id)
  if (!table) throw new Error('Fixture table was not created')
  return table
}

const notes = (note: string, count: number) => Array.from({ length: count }, () => ({ note }))

function insert(table: TableDefinition, note: string, count: number) {
  return batchInsertRows(
    {
      tableId: table.id,
      workspaceId,
      rows: notes(note, count),
      secretProvenance: undefined,
      capabilityGovernedUserId: null,
      capabilityGovernedHoldsGrants: false,
    },
    table,
    'test'
  )
}

async function total(table: TableDefinition, options: QueryOptions = {}) {
  return (await queryRows(table, { limit: 1, ...options }, 'test')).totalCount
}

describe('the total of a table', () => {
  beforeAll(async () => {
    await db.insert(user).values({
      id: userId,
      name: 'Row total fixture',
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Row total fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
  })

  beforeEach(() => {
    tableBillingMockFns.mockAssertRowCapacity.mockResolvedValue(10_000)
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('is the number of rows after every kind of write, folded or not', async () => {
    const table = await createTable()
    const steps: Array<[rows: number, write: () => Promise<unknown>]> = [
      [0, async () => {}],
      [3, () => insert(table, 'keep', 3)],
      [3, () => foldTableRowChanges(table.id)],
      [
        8,
        () =>
          bulkInsertImportBatch(
            {
              tableId: table.id,
              workspaceId,
              userId,
              rows: notes('imported', 5),
              startPosition: 3,
            },
            table,
            'test'
          ),
      ],
      [3, () => deleteRowsByFilter(table, { filter: { note: 'imported' } }, 'test')],
      [
        3,
        () =>
          db
            .transaction(async (tx) => {
              await tx.delete(userTableRows).where(eq(userTableRows.tableId, table.id))
              throw new Error('rolled back')
            })
            .catch(() => {}),
      ],
      [0, () => deleteAllTableRows(table)],
      [0, () => foldTableRowChanges(table.id)],
    ]
    for (const [rows, write] of steps) {
      await write()
      expect(await db.$count(userTableRows, eq(userTableRows.tableId, table.id))).toBe(rows)
      expect(await total(table)).toBe(rows)
    }
    expect(await db.$count(userTableRowChanges, eq(userTableRowChanges.tableId, table.id))).toBe(0)
  })

  it('counts only what a filter matches', async () => {
    const table = await createTable()
    await insert(table, 'keep', 3)
    await insert(table, 'other', 2)
    expect(await total(table, { filter: { note: 'other' } })).toBe(2)
    expect(
      await total(table, { predicate: { all: [{ field: 'note', op: 'eq', value: 'keep' }] } })
    ).toBe(3)
  })

  it('leaves out the rows a running deletion will remove, and counts the spared ones', async () => {
    const table = await createTable()
    await insert(table, 'keep', 3)
    await insert(table, 'doomed', 2)
    const startDeletion = async (scope: Partial<TableDeleteJobPayload>) => {
      await db.delete(tableJobs).where(eq(tableJobs.tableId, table.id))
      await db.insert(tableJobs).values({
        id: generateId(),
        tableId: table.id,
        workspaceId,
        type: 'delete',
        payload: { cutoff: new Date(Date.now() + 60_000).toISOString(), ...scope },
      })
    }
    await startDeletion({ filter: { note: 'doomed' } })
    expect(await total(table)).toBe(3)
    await startDeletion({})
    expect(await total(table)).toBe(0)
    /** A deletion of a limited number of rows hides none of them while it runs. */
    await startDeletion({ filter: { note: 'doomed' }, maxRows: 1 })
    expect(await total(table)).toBe(5)
    await db.update(tableJobs).set({ status: 'canceled' }).where(eq(tableJobs.tableId, table.id))
    expect(await total(table)).toBe(5)
  })

  it('is zero through a workspace the table is not in', async () => {
    const table = await createTable()
    await insert(table, 'keep', 3)
    expect(await total({ ...table, workspaceId: generateId() })).toBe(0)
  })
})
