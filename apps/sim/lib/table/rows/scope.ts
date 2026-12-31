import { userTableDefinitions } from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'

/**
 * Whether the table is in the workspace, for a query over `user_table_rows` that also filters on the
 * same `table_id`: a table id from another workspace then matches no row. The definition decides,
 * never a row's own `workspace_id`, which repeats it and lags behind while a moved table's rows are
 * re-stamped. It reads nothing from the row, so Postgres evaluates it once per statement.
 */
export function tableInWorkspace(tableId: string, workspaceId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM ${userTableDefinitions} WHERE ${userTableDefinitions.id} = ${tableId} AND ${userTableDefinitions.workspaceId} = ${workspaceId})`
}
