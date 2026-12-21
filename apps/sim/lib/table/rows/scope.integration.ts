/**
 * Which workspace reaches a table's rows, against real PostgreSQL: the one the table is in, whatever
 * the rows themselves say, for every path that reads, changes or deletes rows.
 */
import { db } from '@sim/db'
import {
  tableRowExecutions,
  user,
  userTableDefinitions,
  userTableRows,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { tableTriggerMock } from '@sim/testing/mocks/table-trigger.mock'
import { tableWorkflowColumnsMock } from '@sim/testing/mocks/table-workflow-columns.mock'
import { generateId } from '@sim/utils/id'
import { asc, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/table/trigger', () => tableTriggerMock)
vi.mock('@/lib/table/workflow-columns', () => tableWorkflowColumnsMock)

import { queryTableAnalytics } from '@/lib/table/analytics/query'
import { countFilledCellsByColumn, readColumnRetypePage } from '@/lib/table/columns/service'
import { bulkClearWorkflowGroupCells } from '@/lib/table/dispatcher'
import { deleteAllTableRows } from '@/lib/table/import-data'
import { selectExportRowPage } from '@/lib/table/jobs/service'
import { assertRowDelete } from '@/lib/table/mutation-locks'
import { stripGroupExecutions } from '@/lib/table/rows/executions'
import { deletePageByIds, selectRowDataPage, selectRowIdPage } from '@/lib/table/rows/ordering'
import {
  batchUpdateRows,
  deleteRow,
  deleteRowsByFilter,
  deleteRowsByIds,
  findRowMatches,
  getRowById,
  queryRows,
  replaceTableRows,
  requireTableRowIds,
  updateRow,
  updateRowsByFilter,
  upsertRow,
} from '@/lib/table/rows/service'
import { getTableById } from '@/lib/table/service'
import type { TableDefinition } from '@/lib/table/types'
import { runCleanupTableRowTtl } from '@/background/cleanup-table-row-ttl'

const workspaceId = generateId()
const elsewhereId = generateId()
const userId = generateId()
const EXPIRED = '2020-01-01T00:00:00Z'
const GROUP = 'enrich'

/** A table in `workspaceId` whose three rows still say `elsewhereId`, as after a move. */
async function createTable(): Promise<{ table: TableDefinition; ids: string[] }> {
  const id = generateId()
  await db.insert(userTableDefinitions).values({
    id,
    workspaceId,
    name: id,
    createdBy: userId,
    schema: {
      columns: [
        { id: 'key', name: 'key', type: 'string', unique: true },
        { id: 'note', name: 'note', type: 'string' },
        { id: 'expires', name: 'expires', type: 'ttl' },
      ],
    },
  })
  const ids = ['a', 'b', 'c'].map((suffix) => `${id}-${suffix}`)
  await db.insert(userTableRows).values(
    ids.map((rowId, position) => ({
      id: rowId,
      tableId: id,
      workspaceId: elsewhereId,
      position,
      orderKey: `a${position}`,
      data: { key: rowId, note: 'first', expires: EXPIRED },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    }))
  )
  await db.insert(tableRowExecutions).values(
    ids.map((rowId) => ({
      tableId: id,
      rowId,
      groupId: GROUP,
      status: 'error',
      workflowId: 'enrichment',
    }))
  )
  const table = await getTableById(id)
  if (!table) throw new Error('Fixture table was not created')
  return { table, ids }
}

/** Every stored cell and run state of the table. */
async function stored(tableId: string) {
  return {
    rows: await db
      .select({ id: userTableRows.id, data: userTableRows.data })
      .from(userTableRows)
      .where(eq(userTableRows.tableId, tableId))
      .orderBy(asc(userTableRows.id)),
    runs: await db.$count(tableRowExecutions, eq(tableRowExecutions.tableId, tableId)),
  }
}

type Path<T> = (table: TableDefinition, ids: string[]) => Promise<T>

/** How many rows each read finds. */
const READS: Record<string, Path<number>> = {
  'a page': async (table) => (await queryRows(table, { includeTotal: false }, 'test')).rows.length,
  'a page after a row': async (table) =>
    (
      await queryRows(
        table,
        { limit: 5, includeTotal: false, after: { orderKey: 'Zz', id: 'before' } },
        'test'
      )
    ).rows.length,
  'a total': async (table) => (await queryRows(table, { limit: 1 }, 'test')).totalCount ?? 0,
  'a filter': async (table) =>
    (await queryRows(table, { limit: 5, filter: { note: 'first' } }, 'test')).totalCount ?? 0,
  'a search': async (table) => (await findRowMatches(table, { q: 'first' }, 'test')).matches.length,
  'an export': async (table) => (await selectExportRowPage(table, null, 10)).length,
  analytics: async (table) =>
    Number(
      (
        await queryTableAnalytics(table, {
          from: '2025-12-31T00:00:00Z',
          to: '2026-01-02T00:00:00Z',
          aggregate: { total: { op: 'count' } },
        })
      ).rows[0].total
    ),
  'rows by id': async (table, ids) => {
    const found = await Promise.all(ids.map((id) => getRowById(table.id, id, table.workspaceId)))
    return found.filter(Boolean).length
  },
  'a selection': (table, ids) =>
    requireTableRowIds(table.id, table.workspaceId, ids).then(
      () => ids.length,
      () => 0
    ),
  'the rows to delete': async (table) =>
    (
      await selectRowIdPage({
        tableId: table.id,
        workspaceId: table.workspaceId,
        cutoff: new Date(),
        limit: 10,
      })
    ).length,
  'the rows to update': async (table) =>
    (
      await selectRowDataPage({
        tableId: table.id,
        workspaceId: table.workspaceId,
        cutoff: new Date(),
        limit: 10,
      })
    ).length,
  'the cells of a column to delete': async (table) =>
    (await countFilledCellsByColumn(db, table.id, table.workspaceId, ['note'])).get('note') ?? 0,
  'the cells of a column to convert': async (table) =>
    (await readColumnRetypePage(db, table.id, table.workspaceId, 'note', 10)).length,
}

const unvouched = {
  secretProvenance: undefined,
  capabilityGovernedUserId: null,
  capabilityGovernedHoldsGrants: false,
}

/** Each write changes something of the fixture table. */
const WRITES: Record<string, Path<unknown>> = {
  'an edit': (table, ids) =>
    updateRow(
      {
        tableId: table.id,
        workspaceId: table.workspaceId,
        rowId: ids[0],
        data: { note: 'x' },
        ...unvouched,
      },
      table,
      'test'
    ),
  'a batch edit': (table, ids) =>
    batchUpdateRows(
      {
        tableId: table.id,
        workspaceId: table.workspaceId,
        updates: [{ rowId: ids[0], data: { note: 'x' } }],
        capabilityGovernedUserId: null,
        capabilityGovernedHoldsGrants: false,
      },
      table,
      'test'
    ),
  'an edit by filter': (table) =>
    updateRowsByFilter(
      table,
      { filter: { note: 'first' }, data: { note: 'x' }, ...unvouched },
      'test'
    ),
  'an upsert': (table, ids) =>
    upsertRow(
      {
        tableId: table.id,
        workspaceId: table.workspaceId,
        data: { key: ids[0], note: 'x' },
        conflictTarget: 'key',
        ...unvouched,
      },
      table,
      'test'
    ),
  'a replacement': (table) =>
    replaceTableRows(
      { tableId: table.id, workspaceId: table.workspaceId, rows: [], secretProvenance: undefined },
      table,
      'test'
    ),
  'deleting a row': (table, ids) => deleteRow(table, ids[0], 'test'),
  'deleting rows by id': (table, ids) =>
    deleteRowsByIds(
      table,
      { tableId: table.id, workspaceId: table.workspaceId, rowIds: ids },
      'test'
    ),
  'deleting rows by filter': (table) =>
    deleteRowsByFilter(table, { filter: { note: 'first' } }, 'test'),
  'a deletion job': (table, ids) =>
    deletePageByIds(table.id, table.workspaceId, ids, assertRowDelete(table)),
  'emptying the table': (table) => deleteAllTableRows(table),
  'clearing the cells of a run': (table) =>
    bulkClearWorkflowGroupCells({
      tableId: table.id,
      workspaceId: table.workspaceId,
      groups: [{ id: GROUP, outputs: [{ columnName: 'note' }] }],
      mode: 'all',
    }),
  'clearing the cells that failed': (table) =>
    bulkClearWorkflowGroupCells({
      tableId: table.id,
      workspaceId: table.workspaceId,
      groups: [{ id: GROUP, outputs: [{ columnName: 'note' }] }],
      mode: 'incomplete',
    }),
  'dropping a run column': (table) =>
    stripGroupExecutions(db, table.id, [GROUP], { expectedWorkspaceId: table.workspaceId }),
}

describe('the rows of a table', () => {
  beforeAll(async () => {
    await db.insert(user).values({
      id: userId,
      name: 'Row scope fixture',
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    for (const id of [workspaceId, elsewhereId])
      await insertWorkspaceFixture(db, {
        id,
        name: 'Row scope fixture',
        ownerId: userId,
        billedAccountUserId: userId,
      })
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, elsewhereId]))
    await db.delete(user).where(eq(user.id, userId))
  })

  it.each(Object.entries(READS))(
    'are found by %s in its workspace, and by none in another',
    async (_name, read) => {
      const { table, ids } = await createTable()
      expect(await read(table, ids)).toBe(3)
      const foreign = { ...table, workspaceId: elsewhereId }
      expect(await read(foreign, ids)).toBe(0)
    }
  )

  it.each(Object.entries(WRITES))(
    'are changed by %s in its workspace, and by none in another',
    async (_name, write) => {
      const { table, ids } = await createTable()
      const before = await stored(table.id)
      /** Some paths report an unreachable row and some change nothing; neither may touch it. */
      await write({ ...table, workspaceId: elsewhereId }, ids).catch(() => {})
      expect(await stored(table.id)).toEqual(before)
      await write(table, ids)
      expect(await stored(table.id)).not.toEqual(before)
    }
  )

  it('expire by the workspace the table is in, not the one its rows still name', async () => {
    const { table } = await createTable()
    const retire = (id: string, retiredAt: Date | null) =>
      db.update(workspace).set({ retiredAt }).where(eq(workspace.id, id))
    await retire(workspaceId, new Date())
    await runCleanupTableRowTtl()
    expect((await stored(table.id)).rows).toHaveLength(3)
    await retire(workspaceId, null)
    await retire(elsewhereId, new Date())
    await runCleanupTableRowTtl()
    expect((await stored(table.id)).rows).toEqual([])
  })
})
