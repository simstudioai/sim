import {
  pinnedItem,
  tableJobs,
  tableRowExecutions,
  tableRunDispatches,
  tableViews,
  userTableDefinitions,
  workflow,
} from '@sim/db/schema'
import { and, asc, eq, gt, inArray, isNull } from 'drizzle-orm'
import type { RetiredItemBlocker } from '@/lib/api/contracts/v2/retired-workspaces'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import type { CancelledDispatch } from '@/lib/table/cancelled-work'
import { TABLE_JOB_STALE_THRESHOLD_MINUTES, TABLE_LIMITS } from '@/lib/table/constants'
import { type CancelledCellMarker, cancelUnfinishedCells } from '@/lib/table/rows/executions'
import type { TableSchema } from '@/lib/table/types'
import { WORKSPACE_ITEM_RESTAMP_EVENT } from '@/lib/workspaces/retirement/move/restamp-event'
import { freeName, type MoveScope } from '@/lib/workspaces/retirement/move/scope'

/** Time a cell's worker takes to write its last state after its run limit. */
const CELL_STOP_MARGIN_MS = 5 * 60 * 1000

/** The runs a move stopped, to announce once it commits. */
export interface CancelledTableWork {
  dispatches: CancelledDispatch[]
  cells: CancelledCellMarker[]
}

interface LockedTable {
  id: string
  name: string
  schema: TableSchema
}

/**
 * Locks the requested tables that are in the source workspace. Not `FOR UPDATE`, which would wait
 * for every open transaction that wrote a row of them.
 */
export async function lockTables(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  ids: readonly string[]
): Promise<LockedTable[]> {
  if (ids.length === 0) return []
  const rows = await tx
    .select({
      id: userTableDefinitions.id,
      name: userTableDefinitions.name,
      schema: userTableDefinitions.schema,
    })
    .from(userTableDefinitions)
    .where(
      and(
        inArray(userTableDefinitions.id, [...ids]),
        eq(userTableDefinitions.workspaceId, sourceWorkspaceId),
        isNull(userTableDefinitions.archivedAt)
      )
    )
    .orderBy(asc(userTableDefinitions.id))
    .for('no key update')
  return rows.map((row) => ({ ...row, schema: row.schema as TableSchema }))
}

/**
 * The tables that cannot move: one with a column that runs a workflow of the source workspace, which
 * would stay behind unless the request moves it too, and one that work is still writing to. That work names the old workspace, so it
 * would fail or lose its result. Work that has gone silent is dead and holds nothing here: a job
 * without progress for {@link TABLE_JOB_STALE_THRESHOLD_MINUTES}, and a cell last written longer ago than
 * `cellRunLimitMs`, the source's limit on a run, at which its worker gives up. A table job's 95 minutes
 * do not bound a cell: an organization can allow runs longer than that.
 */
export async function findTableBlockers(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  tables: readonly LockedTable[],
  cellRunLimitMs: number,
  /** Workflows moving in the same request, which a column may run. */
  movingWorkflowIds: ReadonlySet<string>
): Promise<RetiredItemBlocker[]> {
  if (tables.length === 0) return []
  const workflows = (await readColumnWorkflows(tx, sourceWorkspaceId, tables)).filter(
    ({ id }) => !movingWorkflowIds.has(id)
  )
  const busy = await findBusyTables(
    tx,
    tables.map((table) => table.id),
    cellRunLimitMs
  )
  return tables.flatMap((table): RetiredItemBlocker[] => {
    const item = { kind: 'table', id: table.id, name: table.name } as const
    const used = new Set((table.schema.workflowGroups ?? []).map((group) => group.workflowId))
    const missing = workflows.filter(({ id }) => used.has(id))
    if (missing.length > 0) {
      return [
        {
          ...item,
          reason: 'missing_dependency',
          missing: missing.map(({ id, name }) => ({ kind: 'workflow', id, name })),
          clearable: false,
        },
      ]
    }
    return busy.has(table.id) ? [{ ...item, reason: 'busy', missing: [], clearable: false }] : []
  })
}

/**
 * The workflows of the source workspace that columns of the tables run, by name. A deleted one counts
 * too: restored there, it would run with the old workspace's secrets.
 */
async function readColumnWorkflows(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  tables: readonly LockedTable[]
): Promise<{ id: string; name: string }[]> {
  const ids = tables.flatMap(({ schema }) =>
    (schema.workflowGroups ?? []).flatMap(({ workflowId }) => (workflowId ? [workflowId] : []))
  )
  if (ids.length === 0) return []
  return tx
    .select({ id: workflow.id, name: workflow.name })
    .from(workflow)
    .where(
      and(inArray(workflow.id, [...new Set(ids)]), eq(workflow.workspaceId, sourceWorkspaceId))
    )
    .orderBy(asc(workflow.name), asc(workflow.id))
}

/** The tables with a job, or a cell a worker has started, that may still be running. */
async function findBusyTables(
  tx: DbTransaction,
  tableIds: string[],
  cellRunLimitMs: number
): Promise<Set<string>> {
  const staleBefore = new Date(Date.now() - TABLE_JOB_STALE_THRESHOLD_MINUTES * 60 * 1000)
  /**
   * A running cell is written when its worker starts it and as it goes, until its run limit. With no
   * limit, nothing tells a dead one from a slow one, so every running cell holds the table.
   */
  const writtenBefore =
    cellRunLimitMs > 0 ? new Date(Date.now() - cellRunLimitMs - CELL_STOP_MARGIN_MS) : null
  const jobs = await tx
    .selectDistinct({ id: tableJobs.tableId })
    .from(tableJobs)
    .where(
      and(
        inArray(tableJobs.tableId, tableIds),
        eq(tableJobs.status, 'running'),
        gt(tableJobs.updatedAt, staleBefore)
      )
    )
  const cells = await tx
    .selectDistinct({ id: tableRowExecutions.tableId })
    .from(tableRowExecutions)
    .where(
      and(
        inArray(tableRowExecutions.tableId, tableIds),
        eq(tableRowExecutions.status, 'running'),
        writtenBefore ? gt(tableRowExecutions.updatedAt, writtenBefore) : undefined
      )
    )
  return new Set([...jobs, ...cells].map(({ id }) => id))
}

/** A table name's numbered copy, which keeps to the letters, digits and underscores of a new one. */
function numberedName(name: string, copy: number): string {
  if (copy === 1) return name
  const suffix = `_${copy}`
  return `${name.slice(0, TABLE_LIMITS.MAX_TABLE_NAME_LENGTH - suffix.length)}${suffix}`
}

/**
 * Gives the tables to the target workspace, at its root because folders cannot change workspace.
 * Their rows follow at once, since the definition decides which workspace they are in; a job brings
 * the rows' own copy of it up to date. Unfinished work is ended, so a worker that was only silent
 * finds it no longer owns the job. The caller holds both workspaces' locks and the tables'.
 */
export async function rehomeTables(
  tx: DbTransaction,
  { targetWorkspaceId, ownerId }: MoveScope,
  tables: readonly LockedTable[]
): Promise<CancelledTableWork> {
  if (tables.length === 0) return { dispatches: [], cells: [] }
  const ids = tables.map((table) => table.id)
  const now = new Date()
  await tx
    .delete(pinnedItem)
    .where(and(eq(pinnedItem.resourceType, 'table'), inArray(pinnedItem.resourceId, ids)))
  await tx
    .update(tableJobs)
    .set({
      status: 'failed',
      error: 'Stopped: the table was moved to another workspace',
      completedAt: now,
      updatedAt: now,
    })
    .where(and(inArray(tableJobs.tableId, ids), eq(tableJobs.status, 'running')))
  const dispatches = await tx
    .update(tableRunDispatches)
    .set({ status: 'cancelled', cancelledAt: now })
    .where(
      and(
        inArray(tableRunDispatches.tableId, ids),
        inArray(tableRunDispatches.status, ['pending', 'dispatching'])
      )
    )
    .returning({
      id: tableRunDispatches.id,
      tableId: tableRunDispatches.tableId,
      scope: tableRunDispatches.scope,
      cursor: tableRunDispatches.cursor,
      mode: tableRunDispatches.mode,
      isManualRun: tableRunDispatches.isManualRun,
    })
  const cells = await cancelUnfinishedCells(tx, ids)
  for (const child of [tableJobs, tableRunDispatches, tableViews]) {
    await tx
      .update(child)
      .set({ workspaceId: targetWorkspaceId })
      .where(inArray(child.tableId, ids))
  }

  for (const table of tables) {
    const name = await freeName(
      (copy) => numberedName(table.name, copy),
      async (candidate) => {
        const [taken] = await tx
          .select({ id: userTableDefinitions.id })
          .from(userTableDefinitions)
          .where(
            and(
              eq(userTableDefinitions.workspaceId, targetWorkspaceId),
              eq(userTableDefinitions.name, candidate),
              isNull(userTableDefinitions.archivedAt)
            )
          )
          .limit(1)
        return taken !== undefined
      }
    )
    await tx
      .update(userTableDefinitions)
      .set({
        workspaceId: targetWorkspaceId,
        folderId: null,
        createdBy: ownerId,
        name,
        updatedAt: now,
      })
      .where(eq(userTableDefinitions.id, table.id))
  }
  await enqueueOutboxEvents(
    tx,
    WORKSPACE_ITEM_RESTAMP_EVENT,
    ids.map((itemId) => ({ kind: 'table', itemId }))
  )
  return { dispatches, cells }
}
