import { type SQL, sql } from 'drizzle-orm'

/** A timeout as an inline SQL literal. Only ever a number, so it cannot carry SQL. */
export function timeoutLiteral(ms: number): SQL {
  if (!Number.isFinite(ms)) throw new Error('A transaction timeout must be a finite number')
  return sql.raw(`'${Math.round(ms)}ms'`)
}
