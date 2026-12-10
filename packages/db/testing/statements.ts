import type { db } from '@sim/db'

/**
 * Every statement `run` sends through `database`'s pool, its transactions included, in order.
 * A batching test compares the count at two input sizes: a batched path sends the same number
 * of statements for both, and a path that queries once per item grows with the input. Work
 * `run` leaves running after it resolves is not counted, so await it inside `run`.
 */
export async function captureStatements(
  database: typeof db,
  run: () => Promise<unknown>
): Promise<string[]> {
  const options = database.$client.options
  const previous = options.debug
  const statements: string[] = []
  options.debug = (_connection, query) => {
    statements.push(query)
  }
  try {
    await run()
  } finally {
    options.debug = previous
  }
  return statements
}
