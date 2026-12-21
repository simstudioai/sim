import { db } from '@sim/db'
import {
  executionLargeValueDependencies,
  executionLargeValueReferences,
  executionLargeValues,
  userTableDefinitions,
  userTableRows,
  workflow,
  workflowExecutionLogs,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { omit } from '@sim/utils/object'
import { and, asc, desc, eq, gt, inArray, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { markWorkflowActivityDirty } from '@/lib/billing/activity-rollup/marks'
import { continueOutboxHandler, type OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import { setTableTxTimeouts } from '@/lib/table/tx'
import { outboxDeadlineNear } from '@/lib/uploads/core/prefix-sweep'
import { WORKSPACE_ITEM_RESTAMP_EVENT } from '@/lib/workspaces/retirement/move/restamp-event'

/** Rows per statement. Only the rows it changes are locked, for that one statement. */
const RESTAMP_BATCH_SIZE = 500

/** Logs per transaction, with their stored values and trace files. */
const LOG_RESTAMP_BATCH_SIZE = 1000

const tablePayloadSchema = z
  .object({
    kind: z.literal('table'),
    itemId: z.string().min(1),
    /** Every row up to this id has been visited in the current pass. */
    afterId: z.string().default(''),
    /** Whether the current pass has changed a row so far. */
    changed: z.boolean().default(false),
  })
  .strict()

/** A log's place in the newest-first walk: its start, then its id. */
const logCursorSchema = z.object({ startedAt: z.string(), id: z.string() }).strict()
type LogCursor = z.output<typeof logCursorSchema>

const workflowPayloadSchema = z
  .object({
    kind: z.literal('workflow'),
    itemId: z.string().min(1),
    /** Every log newer than this has been visited in the current pass. */
    before: logCursorSchema.nullable().default(null),
    changed: z.boolean().default(false),
  })
  .strict()

const payloadSchema = z.discriminatedUnion('kind', [tablePayloadSchema, workflowPayloadSchema])

/**
 * Writes the table's current workspace on those of its next rows after `afterId` that name another,
 * and returns the last row visited (null past the end) with how many it changed. Nothing is locked
 * but the rows it changes, so a batch can write a workspace that a move committing meanwhile
 * replaces; the next pass of {@link itemMoveOutboxHandlers} puts that right.
 */
export async function restampTableRows(
  tableId: string,
  afterId: string,
  limit = RESTAMP_BATCH_SIZE
): Promise<{ lastId: string | null; changed: number }> {
  const page = await db
    .select({ id: userTableRows.id })
    .from(userTableRows)
    .where(and(eq(userTableRows.tableId, tableId), gt(userTableRows.id, afterId)))
    .orderBy(asc(userTableRows.id))
    .limit(limit)
  if (page.length === 0) return { lastId: null, changed: 0 }
  const changed = await db.transaction(async (tx) => {
    await setTableTxTimeouts(tx)
    const rows = await tx
      .update(userTableRows)
      .set({ workspaceId: sql`${userTableDefinitions.workspaceId}` })
      .from(userTableDefinitions)
      .where(
        and(
          eq(userTableDefinitions.id, tableId),
          eq(userTableRows.tableId, tableId),
          inArray(
            userTableRows.id,
            page.map((row) => row.id)
          ),
          ne(userTableRows.workspaceId, userTableDefinitions.workspaceId)
        )
      )
      .returning({ id: userTableRows.id })
    return rows.length
  })
  return { lastId: page[page.length - 1].id, changed }
}

/**
 * Writes the workflow's current workspace on its next logs older than `before`, newest first, with
 * everything that belongs to their runs: the stored values (including the trace), their references
 * and dependencies, the trace files, and the activity of both workspaces' hours. A trace file the
 * old workspace's deletion marked deleted is kept, since its log now lives on. A value moves only
 * from a workspace one of the batch's logs leaves, never from any other; a child workflow that ran
 * under the run's own execution id moves its values with the run, on purpose, since the run's log
 * holds them. Returns the last log visited (null past the end) and how many changed. Like
 * {@link restampTableRows}, a batch racing a later move is put right by the next pass.
 */
async function restampWorkflowLogs(
  workflowId: string,
  before: LogCursor | null,
  limit = LOG_RESTAMP_BATCH_SIZE
): Promise<{ last: LogCursor | null; changed: number }> {
  const page = await db
    /** As text, so the cursor keeps the column's microseconds. */
    .select({
      id: workflowExecutionLogs.id,
      startedAt: sql<string>`${workflowExecutionLogs.startedAt}::text`,
    })
    .from(workflowExecutionLogs)
    .where(
      and(
        eq(workflowExecutionLogs.workflowId, workflowId),
        before
          ? sql`(${workflowExecutionLogs.startedAt}, ${workflowExecutionLogs.id}) < (${before.startedAt}::timestamp, ${before.id})`
          : undefined
      )
    )
    .orderBy(desc(workflowExecutionLogs.startedAt), desc(workflowExecutionLogs.id))
    .limit(limit)
  if (page.length === 0) return { last: null, changed: 0 }
  const changed = await db.transaction(async (tx) => {
    await setTableTxTimeouts(tx)
    const moved = await tx.execute<{
      execution_id: string
      /** ISO 8601 in UTC: a raw read returns the column without its zone. */
      started_at: string
      from_workspace_id: string
      to_workspace_id: string
    }>(sql`
      WITH old AS (
        SELECT ${workflowExecutionLogs.id} AS id, ${workflowExecutionLogs.workspaceId} AS workspace_id
        FROM ${workflowExecutionLogs}
        WHERE ${inArray(
          workflowExecutionLogs.id,
          page.map((row) => row.id)
        )}
        FOR UPDATE
      )
      UPDATE ${workflowExecutionLogs} AS log
      SET workspace_id = current.workspace_id
      FROM old, ${workflow} AS current
      WHERE log.id = old.id AND current.id = ${workflowId} AND log.workflow_id = ${workflowId}
        AND current.workspace_id IS NOT NULL AND old.workspace_id <> current.workspace_id
      RETURNING log.execution_id,
        to_char(log.started_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at,
        old.workspace_id AS from_workspace_id,
        current.workspace_id AS to_workspace_id`)
    if (moved.length === 0) return 0
    const targetWorkspaceId = moved[0].to_workspace_id
    const sourceWorkspaceIds = [...new Set(moved.map((row) => row.from_workspace_id))]
    const executionIds = moved.map((row) => row.execution_id)

    const values = await tx
      .update(executionLargeValues)
      .set({ workspaceId: targetWorkspaceId })
      .where(
        and(
          inArray(executionLargeValues.ownerExecutionId, executionIds),
          inArray(executionLargeValues.workspaceId, sourceWorkspaceIds)
        )
      )
      .returning({ key: executionLargeValues.key })
    await tx
      .update(executionLargeValueReferences)
      .set({ workspaceId: targetWorkspaceId })
      .where(
        and(
          inArray(executionLargeValueReferences.workspaceId, sourceWorkspaceIds),
          inArray(executionLargeValueReferences.executionId, executionIds)
        )
      )
    const keys = values.map((value) => value.key)
    if (keys.length > 0) {
      await tx
        .update(executionLargeValueDependencies)
        .set({ workspaceId: targetWorkspaceId })
        .where(
          and(
            inArray(executionLargeValueDependencies.workspaceId, sourceWorkspaceIds),
            inArray(executionLargeValueDependencies.parentKey, keys)
          )
        )
      await tx
        .update(workspaceFiles)
        .set({
          workspaceId: targetWorkspaceId,
          deletedAt: sql`CASE WHEN ${workspaceFiles.deletedAt} = (SELECT archived_at
            FROM ${workspace} WHERE ${workspace.id} = ${workspaceFiles.workspaceId})
            THEN NULL ELSE ${workspaceFiles.deletedAt} END`,
        })
        .where(
          and(
            inArray(workspaceFiles.key, keys),
            eq(workspaceFiles.context, 'execution'),
            inArray(workspaceFiles.workspaceId, sourceWorkspaceIds)
          )
        )
    }
    await markWorkflowActivityDirty(
      tx,
      moved.flatMap((row) => [
        { workspaceId: row.from_workspace_id, startedAt: new Date(row.started_at) },
        { workspaceId: row.to_workspace_id, startedAt: new Date(row.started_at) },
      ])
    )
    return moved.length
  })
  const last = page[page.length - 1]
  return { last: { startedAt: last.startedAt, id: last.id }, changed }
}

/**
 * One pass step for a moved item: a batch of a table's rows or a workflow's logs. Returns the
 * payload of the next step and whether the pass reached its end.
 */
async function restampStep(
  payload: z.output<typeof payloadSchema>
): Promise<{ next: z.output<typeof payloadSchema>; done: boolean }> {
  if (payload.kind === 'table') {
    const batch = await restampTableRows(payload.itemId, payload.afterId)
    return batch.lastId === null
      ? { next: { ...payload, afterId: '', changed: false }, done: true }
      : {
          next: {
            ...payload,
            afterId: batch.lastId,
            changed: payload.changed || batch.changed > 0,
          },
          done: false,
        }
  }
  const batch = await restampWorkflowLogs(payload.itemId, payload.before)
  return batch.last === null
    ? { next: { ...payload, before: null, changed: false }, done: true }
    : {
        next: { ...payload, before: batch.last, changed: payload.changed || batch.changed > 0 },
        done: false,
      }
}

/**
 * Nothing reads a table row's own workspace to decide what it belongs to, so a table works
 * throughout; for a workflow, its old logs appear in the destination as they are re-stamped,
 * newest first. This keeps the columns true for the references and cleanups that follow them. It
 * passes over the item until a pass changes nothing, so a batch that raced a later move is put
 * right. A row a writer holds past the lock timeout is tried again later, which costs no attempt.
 */
export const itemMoveOutboxHandlers = {
  [WORKSPACE_ITEM_RESTAMP_EVENT]: async (rawPayload, context) => {
    let payload = payloadSchema.parse(rawPayload)
    for (;;) {
      context.signal.throwIfAborted()
      if (outboxDeadlineNear(context)) {
        return continueOutboxHandler(`Continuing to re-stamp a moved ${payload.kind}`)
      }
      let step: Awaited<ReturnType<typeof restampStep>>
      try {
        step = await restampStep(payload)
      } catch (error) {
        if (getPostgresErrorCode(error) !== '55P03') throw error
        return continueOutboxHandler(
          `A row of a moved ${payload.kind} is busy; re-stamping it later`,
          5000
        )
      }
      if (step.done && !payload.changed) return
      payload = step.next
      await context.checkpointPayload(omit(payload, ['kind', 'itemId']))
    }
  },
} satisfies OutboxHandlerRegistry
