import { db } from '@sim/db'
import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

/** The time by the database's clock, which every process shares, to the millisecond below. */
export async function readDatabaseTime(executor: DbOrTx = db): Promise<Date> {
  const [row] = await executor.execute<{ ms: string }>(
    sql`SELECT floor(extract(epoch FROM statement_timestamp()) * 1000)::text AS ms`
  )
  return new Date(Number(row.ms))
}
