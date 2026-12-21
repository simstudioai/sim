import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { sleep } from '@sim/utils/helpers'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres, { type Sql } from 'postgres'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * `patches/postgres@3.4.9.patch` lets Sim's pools send an unprepared query and its parameters in
 * one round trip (`describe_unsafe: false`). A parameter that cannot be encoded now fails while the
 * query is being sent, so these pin that such a failure stays its own: were it to leave the
 * connection out of step, every later query on it would get another query's rows.
 */
describe('unprepared queries sent in one round trip', () => {
  let client: Sql
  let db: ReturnType<typeof drizzle>

  beforeEach(() => {
    client = postgres(readTestDatabaseUrl(), {
      max: 1,
      prepare: false,
      describe_unsafe: false,
      onnotice: () => undefined,
    })
    db = drizzle(client)
  })

  afterEach(async () => {
    await client.end({ timeout: 1 })
  })

  const read = async (value: string, seconds = 0) => {
    const [row] = await db.execute<{ value: string }>(
      sql`SELECT ${value}::text AS value, pg_sleep(${seconds}::float8)`
    )
    return row.value
  }

  /** drizzle runs a query only once something waits on it, so this starts it now. */
  const start = <T>(query: PromiseLike<T>): Promise<T> =>
    Promise.resolve(query.then((rows) => rows))

  const startUnencodable = () => start(db.execute(sql`SELECT ${sql.param(undefined)}::text`))

  it('gives every query its own rows after one fails to encode beside a slow one', async () => {
    await read('warm')
    const slow = read('slow', 0.3)
    await sleep(100)
    const unencodable = startUnencodable()
    const queued = read('queued')

    await expect(unencodable).rejects.toThrow()
    await expect(slow).resolves.toBe('slow')
    await expect(queued).resolves.toBe('queued')
    await expect(read('later')).resolves.toBe('later')
  })

  it('does the same beside a query that has no parameters', async () => {
    await read('warm')
    let slowSettled = false
    const slow = start(
      db.execute<{ value: string }>(sql`SELECT 'slow' AS value, pg_sleep(0.3)`)
    ).finally(() => {
      slowSettled = true
    })
    await sleep(100)

    // The driver sends more queries behind one without parameters, so this fails while it runs.
    await expect(startUnencodable()).rejects.toThrow()
    expect(slowSettled).toBe(false)
    const [row] = await slow
    expect(row.value).toBe('slow')
    await expect(read('later')).resolves.toBe('later')
  })

  it('starts the next result clean after a query that fails partway through its rows', async () => {
    const partial = db.execute(
      sql`SELECT 1 / (${40_000}::int - n) FROM generate_series(1, 50000) AS n`
    )

    await expect(partial).rejects.toThrow()
    const rows = await db.execute<{ value: string }>(sql`SELECT ${'next'}::text AS value`)
    expect([...rows]).toEqual([{ value: 'next' }])
  })

  it('rolls back and frees the connection when a parallel query in a transaction fails', async () => {
    const transaction = db.transaction(async (tx) => {
      await Promise.all([
        tx.execute(sql`SELECT ${'first'}::text`),
        tx.execute(sql`SELECT ${sql.param(undefined)}::text`),
      ])
    })

    await expect(transaction).rejects.toThrow()
    await expect(read('later')).resolves.toBe('later')
  })
})
