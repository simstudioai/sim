import { db } from '@sim/db'
import { userTableDefinitions, userTableRows } from '@sim/db/schema'
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { continueOutboxHandler, type OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import { setTableTxTimeouts } from '@/lib/table/tx'
import { outboxDeadlineNear } from '@/lib/uploads/core/prefix-sweep'
import { WORKSPACE_ITEM_RESTAMP_EVENT } from '@/lib/workspaces/retirement/move/restamp-event'

/** Rows per transaction, whose locks a concurrent edit of one of them waits for. */
const RESTAMP_BATCH_SIZE = 2_000

const payloadSchema = z
  .object({
    kind: z.literal('table'),
    itemId: z.string().min(1),
    /** Every row up to this id is done. */
    afterId: z.string().default(''),
  })
  .strict()

/**
 * Writes the table's current workspace on its next rows after `afterId`, and returns the last of
 * them, or null past the end. The definition stays locked against a move for the batch, so a row is
 * never left naming a workspace the table has since moved on from.
 */
export async function restampTableRows(
  tableId: string,
  afterId: string,
  limit = RESTAMP_BATCH_SIZE
): Promise<string | null> {
  return db.transaction(async (tx) => {
    await setTableTxTimeouts(tx, { statementMs: 60_000 })
    const [table] = await tx
      .select({ workspaceId: userTableDefinitions.workspaceId })
      .from(userTableDefinitions)
      .where(eq(userTableDefinitions.id, tableId))
      .for('share')
    if (!table) return null
    const [page] = await tx.execute<{ lastId: string | null }>(sql`
      WITH page AS MATERIALIZED (
        SELECT id, workspace_id FROM ${userTableRows}
        WHERE table_id = ${tableId} AND id > ${afterId}
        ORDER BY id LIMIT ${limit} FOR NO KEY UPDATE
      ), stamped AS (
        UPDATE ${userTableRows} AS target SET workspace_id = ${table.workspaceId}
        FROM page
        WHERE target.id = page.id AND page.workspace_id <> ${table.workspaceId}
      )
      SELECT max(id) AS "lastId" FROM page`)
    return page.lastId
  })
}

/**
 * Nothing reads the rows' own workspace to decide what they belong to, so a table works throughout;
 * this keeps the column true for the references and cleanups that follow it.
 */
export const itemMoveOutboxHandlers = {
  [WORKSPACE_ITEM_RESTAMP_EVENT]: async (payload, context) => {
    const { itemId, afterId } = payloadSchema.parse(payload)
    let after: string | null = afterId
    while (after !== null) {
      context.signal.throwIfAborted()
      if (outboxDeadlineNear(context)) {
        return continueOutboxHandler('Continuing to re-stamp the rows of a moved table')
      }
      after = await restampTableRows(itemId, after)
      if (after !== null) await context.checkpointPayload({ afterId: after })
    }
  },
} satisfies OutboxHandlerRegistry
