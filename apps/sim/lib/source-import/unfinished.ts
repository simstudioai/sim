import { sourceImportRun } from '@sim/db/schema'
import { sql } from 'drizzle-orm'

/** A run still has work to do. Literal, as in the partial index it has to match. */
export const runUnfinished = sql`${sourceImportRun.status} IN ('queued', 'running', 'paused')`
