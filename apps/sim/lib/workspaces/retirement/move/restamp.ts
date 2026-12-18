import { db } from '@sim/db'
import { userTableDefinitions, userTableRows } from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { and, asc, eq, gt, inArray, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { continueOutboxHandler, type OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import { setTableTxTimeouts } from '@/lib/table/tx'
import { outboxDeadlineNear } from '@/lib/uploads/core/prefix-sweep'
import { WORKSPACE_ITEM_RESTAMP_EVENT } from '@/lib/workspaces/retirement/move/restamp-event'

/** Rows per statement. Only the rows it changes are locked, for that one statement. */
const RESTAMP_BATCH_SIZE = 500

const payloadSchema = z
  .object({
    kind: z.literal('table'),
    itemId: z.string().min(1),
    /** Every row up to this id has been visited in the current pass. */
    afterId: z.string().default(''),
    /** Whether the current pass has changed a row so far. */
    changed: z.boolean().default(false),
  })
  .strict()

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
 * Nothing reads the rows' own workspace to decide what they belong to, so a table works throughout;
 * this keeps the column true for the references and cleanups that follow it. It passes over the rows
 * until a pass changes nothing, so a batch that raced a later move is put right. A row a writer holds
 * past the lock timeout is tried again later, which costs no attempt.
 */
export const itemMoveOutboxHandlers = {
  [WORKSPACE_ITEM_RESTAMP_EVENT]: async (payload, context) => {
    const parsed = payloadSchema.parse(payload)
    let { afterId, changed } = parsed
    for (;;) {
      context.signal.throwIfAborted()
      if (outboxDeadlineNear(context)) {
        return continueOutboxHandler('Continuing to re-stamp the rows of a moved table')
      }
      let batch: Awaited<ReturnType<typeof restampTableRows>>
      try {
        batch = await restampTableRows(parsed.itemId, afterId)
      } catch (error) {
        if (getPostgresErrorCode(error) !== '55P03') throw error
        return continueOutboxHandler('A row of a moved table is busy; re-stamping it later', 5000)
      }
      if (batch.lastId === null) {
        if (!changed) return
        afterId = ''
        changed = false
      } else {
        afterId = batch.lastId
        changed ||= batch.changed > 0
      }
      await context.checkpointPayload({ afterId, changed })
    }
  },
} satisfies OutboxHandlerRegistry
