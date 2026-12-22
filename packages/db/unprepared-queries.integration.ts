import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { sleep } from '@sim/utils/helpers'
import { randomInt } from '@sim/utils/random'
import { type SQL, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres, { type Sql } from 'postgres'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * `patches/postgres@3.4.11.patch` lets Sim's pools send an unprepared query and its parameters in
 * one round trip (`describe_unsafe: false`). A parameter that cannot be encoded now fails while the
 * query is being sent, so these pin that such a failure stays its own: were it to leave the
 * connection out of step, every later query on it would get another query's rows.
 */
describe('unprepared queries sent in one round trip', () => {
  let client: Sql
  let gate: Sql
  let db: ReturnType<typeof drizzle>
  let lockKey: number

  beforeEach(async () => {
    const options = { max: 1, prepare: false, onnotice: () => undefined }
    client = postgres(readTestDatabaseUrl(), { ...options, describe_unsafe: false })
    gate = postgres(readTestDatabaseUrl(), options)
    db = drizzle(client)
    lockKey = randomInt(1, 2 ** 31)
    await gate`SELECT pg_advisory_lock(${lockKey}::bigint)`
  })

  afterEach(async () => {
    await Promise.all([client.end({ timeout: 1 }), gate.end({ timeout: 1 })])
  })

  const read = async (value: string) => {
    const [row] = await db.execute<{ value: string }>(sql`SELECT ${value}::text AS value`)
    return row.value
  }

  /** drizzle runs a query only once something waits on it, so this starts it now. */
  const start = <T>(query: PromiseLike<T>): Promise<T> =>
    Promise.resolve(query.then((rows) => rows))

  const startUnencodable = () => start(db.execute(sql`SELECT ${sql.param(undefined)}::text`))

  /** Starts a query that runs until {@link release}, and returns once the server is running it. */
  const startHeld = async (value: SQL) => {
    // A new connection takes nothing else until its first query ends, so that one goes first.
    await read('warm')
    const held = start(
      db.execute<{ value: string }>(
        sql`SELECT ${value} AS value FROM pg_advisory_xact_lock(${sql.raw(String(lockKey))})`
      )
    )
    for (;;) {
      const [{ waiting }] = await gate<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`
      if (waiting > 0) return { held }
      await sleep(10)
    }
  }

  const release = () => gate`SELECT pg_advisory_unlock(${lockKey}::bigint)`

  it('gives every query its own rows after one fails to encode beside a running one', async () => {
    const { held } = await startHeld(sql`${'held'}::text`)
    const unencodable = expect(startUnencodable()).rejects.toThrow()
    const queued = read('queued')
    await release()

    await unencodable
    await expect(held).resolves.toMatchObject([{ value: 'held' }])
    await expect(queued).resolves.toBe('queued')
    await expect(read('later')).resolves.toBe('later')
  })

  it('does the same beside a query that has no parameters', async () => {
    const { held } = await startHeld(sql`'held'`)
    // The driver sends more queries behind one without parameters, so this fails while it runs.
    await expect(startUnencodable()).rejects.toThrow()
    await release()

    await expect(held).resolves.toMatchObject([{ value: 'held' }])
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

  it('rejects the rest of a transaction whose connection drops, and serves later queries their own rows', async () => {
    const transaction = db.transaction(async (tx) => {
      const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      await gate`SELECT pg_terminate_backend(${Number(row?.pid)})`
      await tx.execute(sql`SELECT ${'after'}::text`)
    })

    await expect(transaction).rejects.toThrow()
    await expect(read('later')).resolves.toBe('later')
  })

  it('types an array parameter before sending it', async () => {
    // Sim's own pools skip loading array types (`fetch_types: false`), so this is the case for a
    // client that loads them; without the type, the array would be sent as the text `a,b,c`.
    const ids = ['a', 'b,c']
    const [row] = await db.execute<{ ids: string[] }>(sql`SELECT ${sql.param(ids)}::text[] AS ids`)

    expect(row.ids).toEqual(ids)
  })
})
