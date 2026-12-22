import type { db } from '@sim/db'

/** A statement sent to PostgreSQL and the values bound to it. */
interface CapturedQuery {
  query: string
  params: Parameters<(typeof db)['$client']['unsafe']>[1]
}

/**
 * Every statement `run` sends through `database`'s pool, its transactions included, in order, with
 * its bound values, so a test can run it again (for example to count the rows it returns). Work
 * `run` leaves running after it resolves is not counted, so await it inside `run`.
 */
export async function captureQueries(
  database: typeof db,
  run: () => Promise<unknown>
): Promise<CapturedQuery[]> {
  const options = database.$client.options
  const previous = options.debug
  const queries: CapturedQuery[] = []
  options.debug = (_connection, query, params) => {
    queries.push({ query, params })
  }
  try {
    await run()
  } finally {
    options.debug = previous
  }
  return queries
}

/**
 * Every statement `run` sends through `database`'s pool, its transactions included, in order.
 * A batching test compares the count at two input sizes: a batched path sends the same number
 * of statements for both, and a path that queries once per item grows with the input.
 */
export async function captureStatements(
  database: typeof db,
  run: () => Promise<unknown>
): Promise<string[]> {
  return (await captureQueries(database, run)).map(({ query }) => query)
}
